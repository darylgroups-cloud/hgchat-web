export const enum HgOpcode {
  HANDSHAKE = 0x01,
  MSG_BIN = 0x02,
  ACK = 0x03,
  EPHEMERAL = 0x04,
  STREAM_CHUNK = 0x05,
}

interface WasmExports {
  memory: WebAssembly.Memory;
  hg_alloc(len: number): number;
  hg_free(ptr: number, len: number): void;
  hg_session_new(seedPtr: number, isInit: number): number;
  hg_session_free(ptr: number): void;
  hg_handshake_hello(ptr: number, outPtr: number): number;
  hg_handshake_accept(ptr: number, inPtr: number, len: number): number;
  hg_encrypt(ptr: number, op: number, flags: number, pPtr: number, pLen: number, oPtr: number, oCap: number): number;
  hg_decrypt(ptr: number, fPtr: number, fLen: number, mPtr: number, pPtr: number, pCap: number): number;
}

let wasmPromise: Promise<WasmExports | null> | null = null;

export function getHgWasm(): Promise<WasmExports | null> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      try {
        const res = await fetch("/hg_proto.wasm");
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const { instance } = await WebAssembly.instantiate(buf, {});
        return instance.exports as unknown as WasmExports;
      } catch {
        return null;
      }
    })();
  }
  return wasmPromise;
}

export class HgWasmSession {
  private ptr: number;
  public ready = false;

  constructor(private w: WasmExports, isInitiator: boolean) {
    const seed = new Uint8Array(36);
    crypto.getRandomValues(seed);
    const sp = w.hg_alloc(36);
    new Uint8Array(w.memory.buffer, sp, 36).set(seed);
    this.ptr = w.hg_session_new(sp, isInitiator ? 1 : 0);
    w.hg_free(sp, 36);
  }

  createHandshake(): Uint8Array<ArrayBuffer> {
    const op = this.w.hg_alloc(47);
    const n = this.w.hg_handshake_hello(this.ptr, op);
    const out = new Uint8Array(this.w.memory.buffer, op, n).slice() as Uint8Array<ArrayBuffer>;
    this.w.hg_free(op, 47);
    return out;
  }

  acceptHandshake(frame: Uint8Array): boolean {
    const ip = this.w.hg_alloc(frame.length);
    new Uint8Array(this.w.memory.buffer, ip, frame.length).set(frame);
    const rc = this.w.hg_handshake_accept(this.ptr, ip, frame.length);
    this.w.hg_free(ip, frame.length);
    if (rc === 0) {
      this.ready = true;
      return true;
    }
    return false;
  }

  packJson(opcode: HgOpcode, obj: Record<string, unknown>): Uint8Array<ArrayBuffer> | null {
    const data = new TextEncoder().encode(JSON.stringify(obj));
    const cap = data.length + 27;
    const pp = this.w.hg_alloc(data.length);
    const opPtr = this.w.hg_alloc(cap);
    new Uint8Array(this.w.memory.buffer, pp, data.length).set(data);
    const n = this.w.hg_encrypt(this.ptr, opcode, 0, pp, data.length, opPtr, cap);
    const out = n > 0 ? (new Uint8Array(this.w.memory.buffer, opPtr, n).slice() as Uint8Array<ArrayBuffer>) : null;
    this.w.hg_free(pp, data.length);
    this.w.hg_free(opPtr, cap);
    return out;
  }

  unpackJson(frame: Uint8Array): { opcode: number; data: any } | null {
    const fp = this.w.hg_alloc(frame.length);
    const mp = this.w.hg_alloc(6);
    const pp = this.w.hg_alloc(frame.length);
    new Uint8Array(this.w.memory.buffer, fp, frame.length).set(frame);
    const n = this.w.hg_decrypt(this.ptr, fp, frame.length, mp, pp, frame.length);
    const meta = new Uint8Array(this.w.memory.buffer, mp, 6).slice();
    const plain = n >= 0 ? new Uint8Array(this.w.memory.buffer, pp, n).slice() : null;
    this.w.hg_free(fp, frame.length);
    this.w.hg_free(mp, 6);
    this.w.hg_free(pp, frame.length);
    if (!plain) return null;
    try {
      return { opcode: meta[0], data: JSON.parse(new TextDecoder().decode(plain)) };
    } catch {
      return null;
    }
  }

  close(): void {
    if (this.ptr) {
      this.w.hg_session_free(this.ptr);
      this.ptr = 0;
    }
  }
}

export class HgProtoSocket {
  public ws: WebSocket;
  private session: HgWasmSession | null = null;
  private authed = false;
  private outbox: Array<{ opcode: HgOpcode; payload: Record<string, unknown> }> = [];
  private pingTimer: number | null = null;

  constructor(
    url: string,
    onPacket: (pkt: any) => void,
    onClose?: (ev?: CloseEvent) => void,
    getAuthPayload?: () => Promise<Record<string, unknown> | null>
  ) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";

    this.ws.onopen = async () => {
      const wasm = await getHgWasm();
      if (wasm && this.ws.readyState === WebSocket.OPEN) {
        this.session = new HgWasmSession(wasm, true);
        this.ws.send(this.session.createHandshake());
      } else {
        this.ws.close(1011, "WASM crypto unavailable");
        return;
      }
      this.pingTimer = window.setInterval(() => {
        this.send(HgOpcode.EPHEMERAL, { type: "ping" });
      }, 25000);
    };

    this.ws.onmessage = async (ev) => {
      if (typeof ev.data === "string") {
        return;
      }
      if (!(ev.data instanceof ArrayBuffer) || !this.session) return;
      const frame = new Uint8Array(ev.data);
      if (frame.length >= 4 && frame[0] === 0x48 && frame[1] === 0x47 && frame[2] === 0x01 && frame[3] === HgOpcode.HANDSHAKE) {
        if (this.session.acceptHandshake(frame)) {
          if (getAuthPayload) {
            const authObj = await getAuthPayload().catch(() => null);
            if (!authObj || this.ws.readyState !== WebSocket.OPEN || !this.session?.ready) {
              this.ws.close(4001, "Missing auth payload");
              return;
            }
            const authBin = this.session.packJson(HgOpcode.MSG_BIN, authObj);
            if (authBin) this.ws.send(authBin);
          } else {
            this.authed = true;
            this.flushEncrypted();
          }
        }
        return;
      }
      const unpacked = this.session.unpackJson(frame);
      if (!unpacked) return;
      if (unpacked.data?.type === "auth_ok") {
        this.authed = true;
        this.flushEncrypted();
        return;
      }
      onPacket(unpacked.data);
    };

    this.ws.onclose = (ev) => {
      if (this.pingTimer) window.clearInterval(this.pingTimer);
      this.session?.close();
      this.session = null;
      this.authed = false;
      onClose?.(ev);
    };
  }

  private flushEncrypted(): void {
    if (!this.session?.ready || !this.authed || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.outbox.length > 0) {
      const item = this.outbox.shift()!;
      const bin = this.session.packJson(item.opcode, item.payload);
      if (bin) this.ws.send(bin);
    }
  }

  send(opcode: HgOpcode, payload: Record<string, unknown>): void {
    if (this.ws.readyState === WebSocket.OPEN && this.session?.ready && this.authed) {
      const bin = this.session.packJson(opcode, payload);
      if (bin) {
        this.ws.send(bin);
        return;
      }
    }
    if (this.outbox.length < 64) {
      this.outbox.push({ opcode, payload });
    }
  }

  close(): void {
    if (this.pingTimer) window.clearInterval(this.pingTimer);
    this.session?.close();
    this.session = null;
    this.ws.close();
  }
}
