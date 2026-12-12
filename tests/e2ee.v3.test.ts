import { describe, expect, it, vi } from "vitest";
import vectors from "./vectors/e2ee_v3_vectors.json";

vi.mock("../src/lib/api", () => ({
  apiFetch: vi.fn(),
  getDeviceId: () => "test-dev-web",
}));

import { deriveInitialSenderChainKey, ratchetStep } from "../src/lib/e2ee";

const hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

const bytesToB64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const b64ToBytes = (str: string): Uint8Array => new Uint8Array(Buffer.from(str, "base64"));

describe("E2EE v3 Cross-Platform Vectors (Web)", () => {
  it("matches initial sender chain key, ratchet steps, and AES-GCM wire format", async () => {
    const rawRoomKey = hexToBytes(vectors.roomKeyHex);
    const roomKey = await crypto.subtle.importKey(
      "raw",
      rawRoomKey,
      { name: "AES-GCM" },
      true,
      ["encrypt", "decrypt"]
    );

    const initialCk = await deriveInitialSenderChainKey(
      roomKey,
      vectors.chatId,
      vectors.ver,
      vectors.senderUid,
      vectors.senderDev
    );
    expect(bytesToB64(initialCk)).toBe(vectors.initialChainKeyB64);

    let ck = new Uint8Array(initialCk);
    const enc = new TextEncoder();
    const dec = new TextDecoder();

    for (const step of vectors.steps) {
      const { messageKey, nextChainKey } = await ratchetStep(ck, step.index);
      expect(bytesToB64(messageKey)).toBe(step.messageKeyB64);
      expect(bytesToB64(nextChainKey)).toBe(step.nextChainKeyB64);

      const parts = step.wire.split(":");
      expect(parts.length).toBe(8);
      const header = parts.slice(0, 6).join(":");
      expect(header).toBe(step.header);

      const iv = b64ToBytes(parts[6]);
      const cipher = b64ToBytes(parts[7]);
      const aesKey = await crypto.subtle.importKey("raw", messageKey, { name: "AES-GCM" }, false, [
        "encrypt",
        "decrypt",
      ]);

      const encrypted = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: enc.encode(header) },
          aesKey,
          enc.encode(step.plaintext)
        )
      );
      expect(bytesToB64(encrypted)).toBe(parts[7]);

      const plainBuf = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(header) },
        aesKey,
        cipher
      );
      expect(dec.decode(plainBuf)).toBe(step.plaintext);

      await expect(
        crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: enc.encode(header + ":tampered") },
          aesKey,
          cipher
        )
      ).rejects.toThrow();

      ck = new Uint8Array(nextChainKey);
    }
  });
});
