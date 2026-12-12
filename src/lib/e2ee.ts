import { apiFetch, getDeviceId } from "./api";

const KEYSTORE_DB = "hgchat_keystore_v1";
const KEYSTORE_STORE = "keys";
const DEVICE_KEY_ID = "device_local_aes_v1";
const IDENTITY_PUB_ID = "identity_ecdh_pub_v2";
const IDENTITY_PRIV_ID = "identity_ecdh_priv_v2";
const ROOM_KEY_PREFIX = "room_aes_v1:";
const ROOM_KEY_V2_PREFIX = "room_aes_v2:";

export const E2EE_TEXT_PREFIX = "hg_e2ee:v1:";
export const E2EE_TEXT_PREFIX_V2 = "hg_e2ee:v2:";
export const E2EE_TEXT_PREFIX_V3 = "hg_e2ee:v3:";
export const E2EE_FILE_PREFIX = "hg_e2ee_file:v1:";
export const E2EE_FILE_PREFIX_V2 = "hg_e2ee_file:v2:";
export const LOCAL_ENC_PREFIX = "hg_loc:v1:";
export const E2EE_FILE_CHUNK_SIZE = 6 * 1024 * 1024; // 6MB khớp Multipart R2
const RATCHET_EPOCH_LIMIT = 50;
const PIN_DEV_PREFIX = "pin_dev:";
const CHAIN_V3_PREFIX = "chain_v3:";
const MK_V3_PREFIX = "mk_v3:";

export type RoomE2eeStatus = "verified" | "pending" | "key_changed" | "none";

export interface EncryptedFileEnvelope {
  v: 1;
  fk: string; // Base64 32-byte AES-GCM file key
  iv: string; // Base64 12-byte base IV
  name: string;
  mime: string;
  size: number;
  cs: number;
}

interface PeerDeviceInfo {
  user_id: string;
  device_id: string;
  public_key: string;
}

const roomKeyMemory = new Map<string, CryptoKey>(); // key: `${chatId}:v${ver}`
const roomCurrentVersion = new Map<string, number>();
const roomStatusMemory = new Map<string, RoomE2eeStatus>();
const roomPeerSyncedSession = new Set<string>();

let deviceKeyPromise: Promise<CryptoKey> | null = null;
let identityPairPromise: Promise<CryptoKeyPair> | null = null;

async function loadCachedVersionKey(chatId: string, ver: number): Promise<CryptoKey | null> {
  const memKey = `${chatId}:v${ver}`;
  const inMem = roomKeyMemory.get(memKey);
  if (inMem) return inMem;
  const inDbV2 = await ksGet<CryptoKey>(`${ROOM_KEY_V2_PREFIX}${chatId}:${ver}`);
  if (inDbV2) {
    roomKeyMemory.set(memKey, inDbV2);
    return inDbV2;
  }
  if (ver === 1) {
    const legacy = await ksGet<CryptoKey>(`${ROOM_KEY_PREFIX}${chatId}`);
    if (legacy) {
      roomKeyMemory.set(memKey, legacy);
      return legacy;
    }
  }
  return null;
}

async function storeVersionKey(chatId: string, ver: number, key: CryptoKey): Promise<void> {
  roomKeyMemory.set(`${chatId}:v${ver}`, key);
  await ksSet(`${ROOM_KEY_V2_PREFIX}${chatId}:${ver}`, key);
}

function toBuf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64u: string): Uint8Array {
  let norm = b64u.trim().replace(/-/g, "+").replace(/_/g, "/");
  while (norm.length % 4 !== 0) norm += "=";
  return base64ToBytes(norm);
}

const roomChangedDevices = new Map<string, PeerDeviceInfo[]>();
const roomPendingRotate = new Set<string>();

async function verifyAndPinDevices(chatId: string, devices: PeerDeviceInfo[]): Promise<{
  trusted: PeerDeviceInfo[];
  changed: PeerDeviceInfo[];
}> {
  const trusted: PeerDeviceInfo[] = [];
  const changed: PeerDeviceInfo[] = [];
  for (const d of devices) {
    if (!d?.user_id || !d?.device_id || !d?.public_key) continue;
    const pinKey = `${PIN_DEV_PREFIX}${d.user_id}:${d.device_id}`;
    const pinned = await ksGet<string>(pinKey);
    if (!pinned) {
      await ksSet(pinKey, d.public_key);
      trusted.push(d);
    } else if (pinned === d.public_key) {
      trusted.push(d);
    } else {
      changed.push(d);
    }
  }
  if (changed.length > 0) {
    roomChangedDevices.set(chatId, changed);
    roomStatusMemory.set(chatId, "key_changed");
  } else {
    roomChangedDevices.delete(chatId);
  }
  return { trusted, changed };
}

export function getChangedDevicesForChat(chatId: string): PeerDeviceInfo[] {
  return roomChangedDevices.get(chatId) || [];
}

export async function trustChangedKeysForChat(chatId: string): Promise<boolean> {
  const changed = roomChangedDevices.get(chatId) || [];
  for (const d of changed) {
    await ksSet(`${PIN_DEV_PREFIX}${d.user_id}:${d.device_id}`, d.public_key);
  }
  roomChangedDevices.delete(chatId);
  const curVer = roomCurrentVersion.get(chatId) || 1;
  roomPeerSyncedSession.delete(`${chatId}:v${curVer}`);
  return forceResyncRoomKey(chatId);
}

async function resolveCurrentUserId(): Promise<string> {
  const cached = typeof localStorage !== "undefined" ? localStorage.getItem("hg_e2ee_uid") || "" : "";
  if (cached) return cached;
  const meRes = await apiFetch<{ user?: { id?: string } }>("/api/me").catch(() => null);
  const uid = String(meRes?.user?.id || "").trim();
  if (uid && typeof localStorage !== "undefined") {
    try { localStorage.setItem("hg_e2ee_uid", uid); } catch {}
  }
  return uid;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    toBuf(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, toBuf(data));
  return new Uint8Array(sig);
}

async function hkdfSha256Raw(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toBuf(ikm),
    "HKDF",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: toBuf(salt), info: toBuf(info) },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

export async function deriveInitialSenderChainKey(
  roomKey: CryptoKey,
  chatId: string,
  ver: number,
  senderUid: string,
  senderDev: string
): Promise<Uint8Array> {
  const rawRoom = new Uint8Array(await crypto.subtle.exportKey("raw", roomKey));
  const enc = new TextEncoder();
  return hkdfSha256Raw(
    rawRoom,
    enc.encode(`hgchat-sender-chain-v3:${chatId}:v${ver}`),
    enc.encode(`${senderUid}:${senderDev}`)
  );
}

export async function ratchetStep(chainKey: Uint8Array, index: number): Promise<{ messageKey: Uint8Array; nextChainKey: Uint8Array }> {
  const mkInput = new Uint8Array(5);
  mkInput[0] = 0x01;
  new DataView(mkInput.buffer).setUint32(1, index >>> 0, false);

  const ckInput = new Uint8Array(5);
  ckInput[0] = 0x02;
  new DataView(ckInput.buffer).setUint32(1, index >>> 0, false);

  const messageKey = await hmacSha256(chainKey, mkInput);
  const nextChainKey = await hmacSha256(chainKey, ckInput);
  chainKey.fill(0);
  return { messageKey, nextChainKey };
}

function openKeystore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEYSTORE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEYSTORE_STORE)) {
        db.createObjectStore(KEYSTORE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Không mở được IndexedDB keystore"));
  });
}

async function ksGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openKeystore();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(KEYSTORE_STORE, "readonly");
      const req = tx.objectStore(KEYSTORE_STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

async function ksSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openKeystore();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEYSTORE_STORE, "readwrite");
      tx.objectStore(KEYSTORE_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}

async function syncPeerEnvelopesWithExistingKey(chatId: string, roomKey: CryptoKey, keyVersion: number): Promise<void> {
  const sessionTag = `${chatId}:v${keyVersion}`;
  if (roomPeerSyncedSession.has(sessionTag)) return;
  roomPeerSyncedSession.add(sessionTag);
  try {
    const pair = await ensureIdentityKeyPair();
    const myDeviceId = getDeviceId();
    const res = await apiFetch<{
      current_key_version?: number;
      key?: { encrypted_room_key?: string } | null;
      missing_devices?: PeerDeviceInfo[];
      members?: PeerDeviceInfo[];
    }>(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`);

    const serverVer = Math.max(1, Number(res.current_key_version || keyVersion));
    if (serverVer > keyVersion) {
      roomCurrentVersion.delete(chatId);
      roomPeerSyncedSession.delete(sessionTag);
      return;
    }

    const targets = res.missing_devices && res.missing_devices.length > 0
      ? res.missing_devices
      : (res.members || []);

    const { trusted } = await verifyAndPinDevices(chatId, targets);
    const dedup = new Map<string, PeerDeviceInfo>();
    for (const m of trusted) {
      dedup.set(`${m.user_id}:${m.device_id}`, m);
    }
    if (dedup.size === 0) return;

    const rawRoomBytes = new Uint8Array(await crypto.subtle.exportKey("raw", roomKey));
    const myPubB64 = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const hasMyServerEnvelope = Boolean(res.key?.encrypted_room_key);
    const envelopes: Array<{ user_id: string; device_id: string; encrypted_room_key: string; key_version: number }> = [];

    for (const item of dedup.values()) {
      if (item.device_id === myDeviceId && hasMyServerEnvelope) continue;
      const wrapKey = await derivePairwiseAesKey(pair.privateKey, item.public_key, chatId);
      const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
      const wrapped = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toBuf(iv) },
        wrapKey,
        toBuf(rawRoomBytes)
      );
      envelopes.push({
        user_id: item.user_id,
        device_id: item.device_id,
        encrypted_room_key: `${myPubB64}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(wrapped))}`,
        key_version: keyVersion,
      });
    }

    if (envelopes.length > 0) {
      await apiFetch(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`, {
        method: "POST",
        body: JSON.stringify({ key_version: keyVersion, envelopes }),
      });
    }
    roomStatusMemory.set(chatId, "verified");
  } catch {
    roomPeerSyncedSession.delete(sessionTag);
  }
}

export async function forceResyncRoomKey(chatId: string): Promise<boolean> {
  if (!chatId) return false;
  const curVer = roomCurrentVersion.get(chatId) || 1;
  roomPeerSyncedSession.delete(`${chatId}:v${curVer}`);
  const existing = await loadCachedVersionKey(chatId, curVer);
  if (!existing) {
    const fresh = await getOrCreateRoomKey(chatId);
    return Boolean(fresh);
  }
  await syncPeerEnvelopesWithExistingKey(chatId, existing, curVer);
  roomStatusMemory.set(chatId, "verified");
  return true;
}

export async function rotateRoomKeyForChat(chatId: string): Promise<boolean> {
  if (!chatId) return false;
  roomCurrentVersion.delete(chatId);
  for (const tag of Array.from(roomPeerSyncedSession)) {
    if (tag.startsWith(`${chatId}:`)) roomPeerSyncedSession.delete(tag);
  }
  const key = await getOrCreateRoomKey(chatId);
  return Boolean(key);
}

export async function evictRoomKey(chatId: string): Promise<void> {
  roomCurrentVersion.delete(chatId);
  roomStatusMemory.delete(chatId);
  for (const k of Array.from(roomKeyMemory.keys())) {
    if (k.startsWith(`${chatId}:`)) roomKeyMemory.delete(k);
  }
  for (const tag of Array.from(roomPeerSyncedSession)) {
    if (tag.startsWith(`${chatId}:`)) roomPeerSyncedSession.delete(tag);
  }
  try {
    const db = await openKeystore();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, "readwrite");
      const st = tx.objectStore(KEYSTORE_STORE);
      st.delete(`${ROOM_KEY_PREFIX}${chatId}`);
      const cursorReq = st.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const k = String(cursor.key);
        if (
          k.startsWith(`${ROOM_KEY_V2_PREFIX}${chatId}:`) ||
          k.startsWith(`${CHAIN_V3_PREFIX}${chatId}:`) ||
          k.startsWith(`${MK_V3_PREFIX}${chatId}:`)
        ) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}
}

export async function resetAllRoomRatchetAndKeys(): Promise<void> {
  roomKeyMemory.clear();
  roomCurrentVersion.clear();
  roomStatusMemory.clear();
  roomPeerSyncedSession.clear();
  roomPendingRotate.clear();
  try {
    const db = await openKeystore();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, "readwrite");
      const st = tx.objectStore(KEYSTORE_STORE);
      const cursorReq = st.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const k = String(cursor.key);
        if (
          k.startsWith(ROOM_KEY_PREFIX) ||
          k.startsWith(ROOM_KEY_V2_PREFIX) ||
          k.startsWith(CHAIN_V3_PREFIX) ||
          k.startsWith(MK_V3_PREFIX)
        ) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}
}

export async function clearE2eeMemory(): Promise<void> {
  roomKeyMemory.clear();
  roomCurrentVersion.clear();
  roomStatusMemory.clear();
  roomPeerSyncedSession.clear();
  identityPairPromise = null;
}

async function getDeviceLocalKey(): Promise<CryptoKey> {
  if (!deviceKeyPromise) {
    deviceKeyPromise = (async () => {
      const existing = await ksGet<CryptoKey>(DEVICE_KEY_ID);
      if (existing) return existing;
      const generated = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      await ksSet(DEVICE_KEY_ID, generated);
      return generated;
    })();
  }
  return deviceKeyPromise;
}

export async function encryptLocalText(plain: string): Promise<string> {
  if (!plain || plain.startsWith(LOCAL_ENC_PREFIX)) return plain;
  try {
    const key = await getDeviceLocalKey();
    const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const encoded = new TextEncoder().encode(plain);
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuf(iv) },
      key,
      toBuf(encoded)
    );
    return `${LOCAL_ENC_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
  } catch {
    return plain;
  }
}

export async function decryptLocalText(stored: string): Promise<string> {
  if (!stored || !stored.startsWith(LOCAL_ENC_PREFIX)) return stored;
  try {
    const body = stored.slice(LOCAL_ENC_PREFIX.length);
    const sep = body.indexOf(":");
    if (sep <= 0) return "";
    const iv = base64ToBytes(body.slice(0, sep));
    const cipher = base64ToBytes(body.slice(sep + 1));
    const key = await getDeviceLocalKey();
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBuf(iv) },
      key,
      toBuf(cipher)
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return stored;
  }
}

export async function ensureIdentityKeyPair(): Promise<CryptoKeyPair> {
  if (!identityPairPromise) {
    identityPairPromise = (async () => {
      const savedPub = await ksGet<CryptoKey>(IDENTITY_PUB_ID);
      const savedPriv = await ksGet<CryptoKey>(IDENTITY_PRIV_ID);
      if (savedPub && savedPriv) {
        await publishPublicKeyIfNeeded(savedPub).catch(() => {});
        return { publicKey: savedPub, privateKey: savedPriv };
      }

      const pair = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"]
      );
      await ksSet(IDENTITY_PUB_ID, pair.publicKey);
      await ksSet(IDENTITY_PRIV_ID, pair.privateKey);
      await publishPublicKeyIfNeeded(pair.publicKey).catch(() => {});
      return pair;
    })();
  }
  return identityPairPromise;
}

async function publishPublicKeyIfNeeded(publicKey: CryptoKey): Promise<void> {
  const spki = await crypto.subtle.exportKey("spki", publicKey);
  const pubB64 = bytesToBase64(new Uint8Array(spki));
  const deviceId = getDeviceId();
  const meRes = await apiFetch<{
    bundle: { public_key: string; key_version: number } | null;
  }>("/api/e2ee/keys/me");

  if (!meRes.bundle || !meRes.bundle.public_key || meRes.bundle.public_key !== pubB64) {
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
    await apiFetch("/api/e2ee/keys/me", {
      method: "PUT",
      body: JSON.stringify({
        device_id: deviceId,
        device_name: isMac ? "Web (macOS)" : "Trình duyệt Web",
        public_key: pubB64,
        key_version: 1,
      }),
    });
  }
}

async function derivePairwiseAesKey(myPriv: CryptoKey, peerPubB64: string, chatId: string): Promise<CryptoKey> {
  const peerPub = await crypto.subtle.importKey(
    "spki",
    toBuf(base64ToBytes(peerPubB64)),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPub },
    myPriv,
    256
  );
  const hkdfKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toBuf(new TextEncoder().encode(`hgchat-room-wrap:${chatId}`)),
      info: toBuf(new TextEncoder().encode("aes-gcm-256")),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function getRoomE2eeStatus(chatId: string): RoomE2eeStatus {
  return roomStatusMemory.get(chatId) || "none";
}

export async function getOrCreateRoomKey(
  chatId: string,
  memberUserIds?: string[],
  requestedVersion?: number
): Promise<CryptoKey | null> {
  if (!chatId) return null;

  if (requestedVersion && requestedVersion >= 1) {
    const cachedTarget = await loadCachedVersionKey(chatId, requestedVersion);
    if (cachedTarget) return cachedTarget;
  } else {
    const knownCurVer = roomCurrentVersion.get(chatId);
    if (knownCurVer) {
      const cachedCur = await loadCachedVersionKey(chatId, knownCurVer);
      if (cachedCur) {
        roomStatusMemory.set(chatId, "verified");
        void syncPeerEnvelopesWithExistingKey(chatId, cachedCur, knownCurVer);
        return cachedCur;
      }
    }
  }

  try {
    const pair = await ensureIdentityKeyPair();
    await publishPublicKeyIfNeeded(pair.publicKey).catch(() => {});
    const myDeviceId = getDeviceId();
    const res = await apiFetch<{
      current_key_version?: number;
      has_existing_room_key?: boolean;
      key?: { encrypted_room_key: string; key_version: number } | null;
      keys?: Array<{ encrypted_room_key: string; key_version: number }>;
      missing_devices?: PeerDeviceInfo[];
      members?: PeerDeviceInfo[];
    }>(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`);

    const currentVer = Math.max(1, Number(res.current_key_version || 1));
    roomCurrentVersion.set(chatId, currentVer);

    const { trusted: trustedMembers, changed: changedMembers } = await verifyAndPinDevices(chatId, res.members || []);
    const myPubSpkiB64 = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const allowedSenderPubs = new Set<string>([myPubSpkiB64]);
    for (const tm of trustedMembers) {
      allowedSenderPubs.add(tm.public_key);
    }

    const serverEnvelopes = [
      ...(res.keys || []),
      ...(res.key ? [res.key] : []),
    ];

    for (const env of serverEnvelopes) {
      if (!env?.encrypted_room_key) continue;
      const envVer = Math.max(1, Number(env.key_version || 1));
      const existingVerKey = await loadCachedVersionKey(chatId, envVer);
      if (existingVerKey) continue;
      try {
        const parts = env.encrypted_room_key.split(":");
        if (parts.length === 3) {
          const [senderPubB64, ivB64, cipherB64] = parts;
          if (allowedSenderPubs.size > 1 && !allowedSenderPubs.has(senderPubB64)) {
            continue;
          }
          const wrapKey = await derivePairwiseAesKey(pair.privateKey, senderPubB64, chatId);
          const rawRoomKey = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: toBuf(base64ToBytes(ivB64)) },
            wrapKey,
            toBuf(base64ToBytes(cipherB64))
          );
          const imported = await crypto.subtle.importKey(
            "raw",
            rawRoomKey,
            { name: "AES-GCM", length: 256 },
            true,
            ["encrypt", "decrypt"]
          );
          await storeVersionKey(chatId, envVer, imported);
        }
      } catch {}
    }

    const currentKey = await loadCachedVersionKey(chatId, currentVer);
    if (currentKey) {
      roomStatusMemory.set(chatId, changedMembers.length > 0 ? "key_changed" : "verified");
      if ((res.missing_devices || []).length > 0) {
        void syncPeerEnvelopesWithExistingKey(chatId, currentKey, currentVer);
      }
      if (requestedVersion && requestedVersion >= 1) {
        return await loadCachedVersionKey(chatId, requestedVersion);
      }
      return currentKey;
    }

    if (res.has_existing_room_key) {
      roomStatusMemory.set(chatId, "pending");
      return null;
    }

    let peerDevices: PeerDeviceInfo[] = (res.members || []).filter(
      (m) => Boolean(m?.user_id && m?.device_id && m?.public_key)
    );
    if (peerDevices.length === 0 && (memberUserIds || []).length > 0) {
      const batchRes = await apiFetch<{ keys: PeerDeviceInfo[] }>("/api/e2ee/keys/batch", {
        method: "POST",
        body: JSON.stringify({ user_ids: (memberUserIds || []).filter(Boolean) }),
      });
      peerDevices = (batchRes.keys || []).filter((m) => Boolean(m?.user_id && m?.device_id && m?.public_key));
    }

    const { trusted: verifiedPeers, changed: changedPeers } = await verifyAndPinDevices(chatId, peerDevices);
    const myPubB64 = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const dedup = new Map<string, PeerDeviceInfo>();
    for (const d of verifiedPeers) {
      dedup.set(`${d.user_id}:${d.device_id}`, d);
    }

    const newRoomKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
    const rawRoomBytes = new Uint8Array(await crypto.subtle.exportKey("raw", newRoomKey));
    const envelopes: Array<{ user_id: string; device_id: string; encrypted_room_key: string; key_version: number }> = [];

    for (const d of dedup.values()) {
      const wrapKey = await derivePairwiseAesKey(pair.privateKey, d.public_key, chatId);
      const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
      const wrapped = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toBuf(iv) },
        wrapKey,
        toBuf(rawRoomBytes)
      );
      envelopes.push({
        user_id: d.user_id,
        device_id: d.device_id,
        encrypted_room_key: `${myPubB64}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(wrapped))}`,
        key_version: currentVer,
      });
    }

    let resolvedMyUid = Array.from(dedup.values()).find((d) => d.device_id === myDeviceId)?.user_id || "";
    if (!resolvedMyUid) {
      const meRes = await apiFetch<{ user?: { id?: string } }>("/api/me").catch(() => null);
      resolvedMyUid = String(meRes?.user?.id || "").trim();
    }
    const hasSelf = Array.from(dedup.values()).some((d) => d.device_id === myDeviceId);
    if (!hasSelf && resolvedMyUid) {
      const wrapKey = await derivePairwiseAesKey(pair.privateKey, myPubB64, chatId);
      const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
      const wrapped = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toBuf(iv) },
        wrapKey,
        toBuf(rawRoomBytes)
      );
      envelopes.push({
        user_id: resolvedMyUid,
        device_id: myDeviceId,
        encrypted_room_key: `${myPubB64}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(wrapped))}`,
        key_version: currentVer,
      });
    }

    if (envelopes.length > 0) {
      const postRes = await apiFetch<{
        ok?: boolean;
        key?: { encrypted_room_key?: string; key_version?: number } | null;
      }>(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`, {
        method: "POST",
        body: JSON.stringify({ key_version: currentVer, envelopes }),
      });
      const canonicalEnv = postRes?.key?.encrypted_room_key;
      if (canonicalEnv) {
        const parts = canonicalEnv.split(":");
        if (parts.length === 3) {
          const [senderPubB64, ivB64, cipherB64] = parts;
          const wrapKey = await derivePairwiseAesKey(pair.privateKey, senderPubB64, chatId);
          const rawCanonical = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: toBuf(base64ToBytes(ivB64)) },
            wrapKey,
            toBuf(base64ToBytes(cipherB64))
          );
          const imported = await crypto.subtle.importKey(
            "raw",
            rawCanonical,
            { name: "AES-GCM", length: 256 },
            true,
            ["encrypt", "decrypt"]
          );
          await storeVersionKey(chatId, currentVer, imported);
          roomStatusMemory.set(chatId, "verified");
          if (requestedVersion && requestedVersion !== currentVer) {
            return await loadCachedVersionKey(chatId, requestedVersion);
          }
          return imported;
        }
      }
      if (postRes?.ok) {
        await storeVersionKey(chatId, currentVer, newRoomKey);
        roomStatusMemory.set(chatId, changedPeers.length > 0 ? "key_changed" : "verified");
        if (requestedVersion && requestedVersion !== currentVer) {
          return await loadCachedVersionKey(chatId, requestedVersion);
        }
        return newRoomKey;
      }
    }
  } catch {}

  roomStatusMemory.set(chatId, "pending");
  return null;
}

async function triggerAutoEpochRotation(chatId: string, prevVer: number): Promise<void> {
  try {
    const nextVer = prevVer + 1;
    const pair = await ensureIdentityKeyPair();
    const myDeviceId = getDeviceId();
    const myUid = await resolveCurrentUserId();
    const res = await apiFetch<{ members?: PeerDeviceInfo[] }>(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`);
    const { trusted } = await verifyAndPinDevices(chatId, res.members || []);
    const myPubB64 = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const dedup = new Map<string, PeerDeviceInfo>();
    for (const d of trusted) dedup.set(`${d.user_id}:${d.device_id}`, d);

    const newRoomKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const rawRoomBytes = new Uint8Array(await crypto.subtle.exportKey("raw", newRoomKey));
    const envelopes: Array<{ user_id: string; device_id: string; encrypted_room_key: string; key_version: number }> = [];

    for (const d of dedup.values()) {
      const wrapKey = await derivePairwiseAesKey(pair.privateKey, d.public_key, chatId);
      const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
      const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: toBuf(iv) }, wrapKey, toBuf(rawRoomBytes));
      envelopes.push({
        user_id: d.user_id,
        device_id: d.device_id,
        encrypted_room_key: `${myPubB64}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(wrapped))}`,
        key_version: nextVer,
      });
    }
    if (myUid && !Array.from(dedup.values()).some((d) => d.device_id === myDeviceId)) {
      const wrapKey = await derivePairwiseAesKey(pair.privateKey, myPubB64, chatId);
      const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
      const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: toBuf(iv) }, wrapKey, toBuf(rawRoomBytes));
      envelopes.push({
        user_id: myUid,
        device_id: myDeviceId,
        encrypted_room_key: `${myPubB64}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(wrapped))}`,
        key_version: nextVer,
      });
    }
    if (envelopes.length > 0) {
      const postRes = await apiFetch<{ ok?: boolean; current_key_version?: number }>(
        `/api/chats/${encodeURIComponent(chatId)}/e2ee-key`,
        {
          method: "POST",
          body: JSON.stringify({ key_version: nextVer, rotate: true, envelopes }),
        }
      );
      if (postRes?.ok) {
        const appliedVer = Math.max(nextVer, Number(postRes.current_key_version || nextVer));
        roomCurrentVersion.set(chatId, appliedVer);
        await storeVersionKey(chatId, appliedVer, newRoomKey);
      }
    }
  } catch {}
}

export async function encryptMessageForChat(
  chatId: string,
  plainText: string,
  memberUserIds?: string[]
): Promise<{ content: string; encrypted: boolean }> {
  if (
    !plainText ||
    plainText.startsWith(E2EE_TEXT_PREFIX_V3) ||
    plainText.startsWith(E2EE_TEXT_PREFIX_V2) ||
    plainText.startsWith(E2EE_TEXT_PREFIX) ||
    plainText.startsWith(E2EE_FILE_PREFIX_V2) ||
    plainText.startsWith(E2EE_FILE_PREFIX)
  ) {
    return {
      content: plainText,
      encrypted:
        plainText.startsWith(E2EE_TEXT_PREFIX_V3) ||
        plainText.startsWith(E2EE_TEXT_PREFIX_V2) ||
        plainText.startsWith(E2EE_TEXT_PREFIX),
    };
  }
  const roomKey = await getOrCreateRoomKey(chatId, memberUserIds);
  if (!roomKey) {
    throw new Error("Chưa đồng bộ được khóa mã hóa E2EE cho phòng chat này. Đã chặn gửi tin nhắn thô.");
  }
  const ver = roomCurrentVersion.get(chatId) || 1;
  const myUid = await resolveCurrentUserId();
  const myDev = getDeviceId();

  if (myUid && myDev) {
    const chainId = `${CHAIN_V3_PREFIX}${chatId}:${ver}:${myUid}:${myDev}`;
    let state = await ksGet<{ idx: number; ckB64: string }>(chainId);
    let idx = 0;
    let ckBytes: Uint8Array;
    if (state && typeof state.idx === "number" && state.ckB64) {
      idx = state.idx;
      ckBytes = base64ToBytes(state.ckB64);
    } else {
      ckBytes = await deriveInitialSenderChainKey(roomKey, chatId, ver, myUid, myDev);
    }
    const { messageKey, nextChainKey } = await ratchetStep(ckBytes, idx);
    await ksSet(chainId, { idx: idx + 1, ckB64: bytesToBase64(nextChainKey) });
    await ksSet(`${MK_V3_PREFIX}${chatId}:${ver}:${myUid}:${myDev}:${idx}`, bytesToBase64(messageKey));

    const enc = new TextEncoder();
    const uidB64u = bytesToBase64Url(enc.encode(myUid));
    const devB64u = bytesToBase64Url(enc.encode(myDev));
    const header = `${E2EE_TEXT_PREFIX_V3}${ver}:${uidB64u}:${devB64u}:${idx}`;
    const mkCrypto = await crypto.subtle.importKey("raw", toBuf(messageKey), { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    messageKey.fill(0);

    const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuf(iv), additionalData: toBuf(enc.encode(header)) },
      mkCrypto,
      toBuf(enc.encode(plainText))
    );

    if (idx + 1 >= RATCHET_EPOCH_LIMIT && !roomPendingRotate.has(`${chatId}:v${ver}`)) {
      roomPendingRotate.add(`${chatId}:v${ver}`);
      void triggerAutoEpochRotation(chatId, ver);
    }

    return {
      content: `${header}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`,
      encrypted: true,
    };
  }

  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toBuf(iv) },
    roomKey,
    toBuf(new TextEncoder().encode(plainText))
  );
  return {
    content: `${E2EE_TEXT_PREFIX_V2}${ver}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`,
    encrypted: true,
  };
}

export async function decryptMessageForChat(chatId: string, content: string, allowRetry = true): Promise<string> {
  if (!content) return content;
  const isV3 = content.startsWith(E2EE_TEXT_PREFIX_V3);
  const isV2 = content.startsWith(E2EE_TEXT_PREFIX_V2);
  const isV1 = content.startsWith(E2EE_TEXT_PREFIX);
  if (!isV3 && !isV2 && !isV1) return content;

  if (isV3) {
    const parts = content.slice(E2EE_TEXT_PREFIX_V3.length).split(":");
    if (parts.length !== 6) return "[Bản mã v3 không hợp lệ]";
    const ver = Math.max(1, Number(parts[0]) || 1);
    const uidB64u = parts[1];
    const devB64u = parts[2];
    const idx = Math.max(0, Math.floor(Number(parts[3]) || 0));
    const ivB64 = parts[4];
    const cipherB64 = parts[5];

    const dec = new TextDecoder();
    const senderUid = dec.decode(base64UrlToBytes(uidB64u));
    const senderDev = dec.decode(base64UrlToBytes(devB64u));
    const header = `${E2EE_TEXT_PREFIX_V3}${ver}:${uidB64u}:${devB64u}:${idx}`;

    const mkStoreKey = `${MK_V3_PREFIX}${chatId}:${ver}:${senderUid}:${senderDev}:${idx}`;
    const chainId = `${CHAIN_V3_PREFIX}${chatId}:${ver}:${senderUid}:${senderDev}`;
    let mkB64 = await ksGet<string>(mkStoreKey);
    const pendingMks: Array<[string, string]> = [];
    let pendingChain: { idx: number; ckB64: string } | null = null;

    if (!mkB64) {
      const roomKey = await getOrCreateRoomKey(chatId, undefined, ver);
      if (!roomKey) return "[Tin nhắn mã hóa E2EE — đang chờ đồng bộ khóa từ thiết bị khác]";
      const state = await ksGet<{ idx: number; ckB64: string }>(chainId);
      const hasState = Boolean(state && typeof state.idx === "number" && state.ckB64);
      let curIdx = hasState ? state!.idx : 0;
      const isHistoricalBackfill = hasState && idx < curIdx;
      let ckBytes: Uint8Array;
      if (isHistoricalBackfill) {
        if (idx > 10000) {
          return "[Khóa phiên nhắn tin đã xoay (Forward Secrecy)]";
        }
        curIdx = 0;
        ckBytes = await deriveInitialSenderChainKey(roomKey, chatId, ver, senderUid, senderDev);
      } else if (hasState) {
        ckBytes = base64ToBytes(state!.ckB64);
      } else {
        ckBytes = await deriveInitialSenderChainKey(roomKey, chatId, ver, senderUid, senderDev);
      }
      if (!isHistoricalBackfill && (idx < curIdx || idx - curIdx > 10000)) {
        ckBytes.fill(0);
        return "[Khóa phiên nhắn tin đã xoay (Forward Secrecy)]";
      }
      const cacheFromIdx = idx - curIdx > 64 ? idx - 64 : curIdx;
      while (curIdx <= idx) {
        const step = await ratchetStep(ckBytes, curIdx);
        const stepMkB64 = bytesToBase64(step.messageKey);
        if (curIdx >= cacheFromIdx) {
          pendingMks.push([`${MK_V3_PREFIX}${chatId}:${ver}:${senderUid}:${senderDev}:${curIdx}`, stepMkB64]);
        }
        if (curIdx === idx) mkB64 = stepMkB64;
        step.messageKey.fill(0);
        ckBytes = step.nextChainKey;
        curIdx += 1;
      }
      if (!isHistoricalBackfill) {
        pendingChain = { idx: curIdx, ckB64: bytesToBase64(ckBytes) };
      }
      ckBytes.fill(0);
    }

    if (!mkB64) return "[Không giải mã được tin nhắn v3 trên thiết bị này]";
    try {
      const rawMk = base64ToBytes(mkB64);
      const mkCrypto = await crypto.subtle.importKey("raw", toBuf(rawMk), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      rawMk.fill(0);
      const plainBuf = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: toBuf(base64ToBytes(ivB64)), additionalData: toBuf(new TextEncoder().encode(header)) },
        mkCrypto,
        toBuf(base64ToBytes(cipherB64))
      );
      for (const [k, v] of pendingMks) {
        await ksSet(k, v);
      }
      if (pendingChain) {
        await ksSet(chainId, pendingChain);
      }
      return new TextDecoder().decode(plainBuf);
    } catch {
      if (allowRetry) {
        roomKeyMemory.delete(`${chatId}:v${ver}`);
        roomCurrentVersion.delete(chatId);
        try {
          const db = await openKeystore();
          await new Promise<void>((resolve) => {
            const tx = db.transaction(KEYSTORE_STORE, "readwrite");
            const st = tx.objectStore(KEYSTORE_STORE);
            st.delete(`${ROOM_KEY_V2_PREFIX}${chatId}:${ver}`);
            if (ver === 1) st.delete(`${ROOM_KEY_PREFIX}${chatId}`);
            st.delete(mkStoreKey);
            st.delete(chainId);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        } catch {}
        const freshKey = await getOrCreateRoomKey(chatId, undefined, ver);
        if (freshKey) {
          return decryptMessageForChat(chatId, content, false);
        }
      }
      return "[Không giải mã được tin nhắn v3 trên thiết bị này]";
    }
  }

  let ver = 1;
  let ivB64 = "";
  let cipherB64 = "";
  if (isV2) {
    const parts = content.slice(E2EE_TEXT_PREFIX_V2.length).split(":");
    if (parts.length !== 3) return "[Bản mã v2 không hợp lệ]";
    ver = Math.max(1, Number(parts[0]) || 1);
    ivB64 = parts[1];
    cipherB64 = parts[2];
  } else {
    const body = content.slice(E2EE_TEXT_PREFIX.length);
    const sep = body.indexOf(":");
    if (sep <= 0) return "[Bản mã không hợp lệ]";
    ivB64 = body.slice(0, sep);
    cipherB64 = body.slice(sep + 1);
  }

  const roomKey = await getOrCreateRoomKey(chatId, undefined, ver);
  if (!roomKey) return "[Tin nhắn mã hóa E2EE — đang chờ đồng bộ khóa từ thiết bị khác]";
  try {
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBuf(base64ToBytes(ivB64)) },
      roomKey,
      toBuf(base64ToBytes(cipherB64))
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    if (allowRetry) {
      roomKeyMemory.delete(`${chatId}:v${ver}`);
      const freshKey = await getOrCreateRoomKey(chatId, undefined, ver);
      if (freshKey) {
        return decryptMessageForChat(chatId, content, false);
      }
    }
    return "[Không giải mã được tin nhắn trên thiết bị này]";
  }
}

function deriveChunkIv(baseIv: Uint8Array, chunkIndex: number): Uint8Array {
  const iv = new Uint8Array(new ArrayBuffer(12));
  iv.set(baseIv);
  const view = new DataView(iv.buffer);
  const tail = view.getUint32(8, false);
  view.setUint32(8, (tail ^ chunkIndex) >>> 0, false);
  return iv;
}

export async function encryptFileForChat(
  chatId: string,
  file: File | Blob,
  fileName: string,
  mimeType: string,
  memberUserIds?: string[]
): Promise<{ encryptedBlob: Blob; encryptedMeta: string } | null> {
  const roomKey = await getOrCreateRoomKey(chatId, memberUserIds);
  if (!roomKey) return null;
  const ver = roomCurrentVersion.get(chatId) || 1;

  const fileKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const rawFileKey = new Uint8Array(await crypto.subtle.exportKey("raw", fileKey));
  const baseIv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));

  const totalChunks = Math.max(1, Math.ceil(file.size / E2EE_FILE_CHUNK_SIZE));
  const encryptedParts: BlobPart[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const start = i * E2EE_FILE_CHUNK_SIZE;
    const end = Math.min(file.size, start + E2EE_FILE_CHUNK_SIZE);
    const sliceBuf = await file.slice(start, end).arrayBuffer();
    const chunkIv = deriveChunkIv(baseIv, i);
    const encChunk = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuf(chunkIv) },
      fileKey,
      sliceBuf
    );
    encryptedParts.push(encChunk);
  }

  const envelope: EncryptedFileEnvelope = {
    v: 1,
    fk: bytesToBase64(rawFileKey),
    iv: bytesToBase64(baseIv),
    name: fileName,
    mime: mimeType || "application/octet-stream",
    size: file.size,
    cs: E2EE_FILE_CHUNK_SIZE,
  };

  const metaIv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const metaCipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toBuf(metaIv) },
    roomKey,
    toBuf(new TextEncoder().encode(JSON.stringify(envelope)))
  );

  return {
    encryptedBlob: new Blob(encryptedParts, { type: "application/octet-stream" }),
    encryptedMeta: `${E2EE_FILE_PREFIX_V2}${ver}:${bytesToBase64(metaIv)}:${bytesToBase64(new Uint8Array(metaCipher))}`,
  };
}

export async function parseEncryptedFileEnvelope(
  chatId: string,
  encryptedMeta: string
): Promise<EncryptedFileEnvelope | null> {
  if (!encryptedMeta) return null;
  const isV2 = encryptedMeta.startsWith(E2EE_FILE_PREFIX_V2);
  const isV1 = encryptedMeta.startsWith(E2EE_FILE_PREFIX);
  if (!isV2 && !isV1) return null;

  let ver = 1;
  let ivB64 = "";
  let cipherB64 = "";
  if (isV2) {
    const parts = encryptedMeta.slice(E2EE_FILE_PREFIX_V2.length).split(":");
    if (parts.length !== 3) return null;
    ver = Math.max(1, Number(parts[0]) || 1);
    ivB64 = parts[1];
    cipherB64 = parts[2];
  } else {
    const body = encryptedMeta.slice(E2EE_FILE_PREFIX.length);
    const sep = body.indexOf(":");
    if (sep <= 0) return null;
    ivB64 = body.slice(0, sep);
    cipherB64 = body.slice(sep + 1);
  }

  const roomKey = await getOrCreateRoomKey(chatId, undefined, ver);
  if (!roomKey) return null;
  try {
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBuf(base64ToBytes(ivB64)) },
      roomKey,
      toBuf(base64ToBytes(cipherB64))
    );
    const env = JSON.parse(new TextDecoder().decode(plainBuf)) as EncryptedFileEnvelope;
    return env?.v === 1 && env.fk && env.iv ? env : null;
  } catch {
    return null;
  }
}

export async function decryptFileBuffer(
  encryptedBuffer: ArrayBuffer,
  envelope: EncryptedFileEnvelope
): Promise<Blob> {
  const fileKey = await crypto.subtle.importKey(
    "raw",
    toBuf(base64ToBytes(envelope.fk)),
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const baseIv = base64ToBytes(envelope.iv);
  const encChunkSize = (envelope.cs || E2EE_FILE_CHUNK_SIZE) + 16; // +16 byte GCM tag
  const totalChunks = Math.max(1, Math.ceil(encryptedBuffer.byteLength / encChunkSize));
  const plainParts: BlobPart[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const start = i * encChunkSize;
    const end = Math.min(encryptedBuffer.byteLength, start + encChunkSize);
    const chunkSlice = encryptedBuffer.slice(start, end);
    const chunkIv = deriveChunkIv(baseIv, i);
    const decBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBuf(chunkIv) },
      fileKey,
      chunkSlice
    );
    plainParts.push(decBuf);
  }

  return new Blob(plainParts, { type: envelope.mime || "application/octet-stream" });
}

export async function computeChatSafetyFingerprint(chatId: string, currentUserId: string): Promise<string> {
  try {
    const devicePubMap = new Map<string, string>();
    const myDeviceId = getDeviceId();
    if (currentUserId) {
      const pair = await ensureIdentityKeyPair();
      const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
      devicePubMap.set(`${currentUserId}:${myDeviceId}`, bytesToBase64(new Uint8Array(spki)));
    }
    const res = await apiFetch<{
      members?: PeerDeviceInfo[];
      missing_devices?: PeerDeviceInfo[];
    }>(`/api/chats/${encodeURIComponent(chatId)}/e2ee-key`);

    for (const item of [...(res.missing_devices || []), ...(res.members || [])]) {
      if (item?.user_id && item?.device_id && item?.public_key) {
        devicePubMap.set(`${item.user_id}:${item.device_id}`, item.public_key);
      }
    }

    const sortedEntries = Array.from(devicePubMap.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (sortedEntries.length === 0) {
      throw new Error("Chưa có khóa công khai thiết bị để tính mã xác minh.");
    }
    const canonical = sortedEntries.map(([uidDev, pub]) => `${uidDev}:${pub}`).join("|");

    const digestBuf = await crypto.subtle.digest(
      "SHA-256",
      toBuf(new TextEncoder().encode(`HGCHAT_E2EE_V2:${chatId}|${canonical}`))
    );
    const bytes = new Uint8Array(digestBuf);
    const nums: string[] = [];
    for (let idx = 0; idx < 12; idx++) {
      const v = ((bytes[idx * 2] << 8) | bytes[idx * 2 + 1]) % 100000;
      nums.push(String(v).padStart(5, "0"));
    }
    return [
      nums.slice(0, 4).join("  "),
      nums.slice(4, 8).join("  "),
      nums.slice(8, 12).join("  "),
    ].join("\n");
  } catch (err) {
    throw err instanceof Error ? err : new Error("Không thể tính mã xác minh khóa E2EE.");
  }
}

export async function exportIdentityPublicKeySpkiB64(): Promise<string> {
  const pair = await ensureIdentityKeyPair();
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return bytesToBase64(new Uint8Array(spki));
}

const VAULT_PREFIX_V3 = "v3:pbkdf2:";
const VAULT_AAD_V3 = "hg_vault:v3";
const VAULT_PBKDF2_ITERATIONS = 600_000;
const MIN_VAULT_PASSPHRASE_LEN = 12;

export function generateRecoveryKey(): string {
  const raw = crypto.getRandomValues(new Uint8Array(24));
  const b64u = bytesToBase64Url(raw).toUpperCase();
  const chunks = b64u.match(/.{1,4}/g) || [b64u];
  return `HGK1-${chunks.join("-")}`;
}

export async function deriveVaultKeyPbkdf2(
  passphrase: string,
  salt: Uint8Array,
  iterations = VAULT_PBKDF2_ITERATIONS
): Promise<Uint8Array> {
  const clean = passphrase.trim();
  if (clean.length < MIN_VAULT_PASSPHRASE_LEN) {
    throw new Error(`Mã khôi phục hoặc mật khẩu E2EE cần tối thiểu ${MIN_VAULT_PASSPHRASE_LEN} ký tự.`);
  }
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", toBuf(enc.encode(clean)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: toBuf(salt), iterations },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

export async function encryptRoomKeysVaultV3(
  rooms: Record<string, string>,
  passphrase: string,
  customSalt?: Uint8Array,
  customIv?: Uint8Array
): Promise<{
  encrypted_vault: string;
  key_salt: string;
  kdf: string;
  vault_version: number;
  room_count: number;
}> {
  const salt = customSalt ? new Uint8Array(customSalt) : crypto.getRandomValues(new Uint8Array(16));
  const iv = customIv ? new Uint8Array(customIv) : crypto.getRandomValues(new Uint8Array(12));
  const sortedRooms: Record<string, string> = {};
  for (const key of Object.keys(rooms).sort()) {
    if (rooms[key]) sortedRooms[key] = rooms[key];
  }
  const enc = new TextEncoder();
  const rawKey = await deriveVaultKeyPbkdf2(passphrase, salt);
  try {
    const aesKey = await crypto.subtle.importKey("raw", toBuf(rawKey), { name: "AES-GCM", length: 256 }, false, [
      "encrypt",
    ]);
    const plainBytes = enc.encode(JSON.stringify({ v: 3, rooms: sortedRooms }));
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuf(iv), additionalData: toBuf(enc.encode(VAULT_AAD_V3)) },
      aesKey,
      toBuf(plainBytes)
    );
    return {
      encrypted_vault: `${VAULT_PREFIX_V3}${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`,
      key_salt: bytesToBase64(salt),
      kdf: "pbkdf2-sha256-600000",
      vault_version: 3,
      room_count: Object.keys(sortedRooms).length,
    };
  } finally {
    rawKey.fill(0);
  }
}

export async function decryptRoomKeysVaultV3(
  encryptedVault: string,
  keySaltB64: string,
  passphrase: string
): Promise<Record<string, string>> {
  const raw = encryptedVault.trim();
  if (!raw.startsWith(VAULT_PREFIX_V3)) {
    throw new Error("Định dạng bản sao lưu Cloud Key Vault không được hỗ trợ.");
  }
  const rest = raw.slice(VAULT_PREFIX_V3.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) {
    throw new Error("Dữ liệu Cloud Key Vault bị lỗi cấu trúc.");
  }
  const iv = base64ToBytes(rest.slice(0, sep));
  const cipher = base64ToBytes(rest.slice(sep + 1));
  const salt = base64ToBytes(keySaltB64.trim());
  const rawKey = await deriveVaultKeyPbkdf2(passphrase, salt);
  try {
    const aesKey = await crypto.subtle.importKey("raw", toBuf(rawKey), { name: "AES-GCM", length: 256 }, false, [
      "decrypt",
    ]);
    const enc = new TextEncoder();
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBuf(iv), additionalData: toBuf(enc.encode(VAULT_AAD_V3)) },
      aesKey,
      toBuf(cipher)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as { rooms?: Record<string, string> };
    if (!parsed || typeof parsed !== "object" || !parsed.rooms || typeof parsed.rooms !== "object") {
      throw new Error("Nội dung bản sao lưu khóa phòng không hợp lệ.");
    }
    return parsed.rooms;
  } catch (err) {
    if (err instanceof Error && err.message.includes("tối thiểu")) throw err;
    throw new Error("Mã khôi phục HGK1- hoặc mật khẩu không đúng.");
  } finally {
    rawKey.fill(0);
  }
}

async function collectAllLocalRoomKeys(): Promise<Record<string, string>> {
  const rooms: Record<string, string> = {};
  const entries: Array<[string, CryptoKey]> = [];
  try {
    const db = await openKeystore();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, "readonly");
      const st = tx.objectStore(KEYSTORE_STORE);
      const cursorReq = st.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const k = String(cursor.key);
        if ((k.startsWith(ROOM_KEY_V2_PREFIX) || k.startsWith(ROOM_KEY_PREFIX)) && cursor.value) {
          entries.push([k, cursor.value as CryptoKey]);
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}

  for (const [k, key] of entries) {
    try {
      const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
      if (raw.byteLength !== 32) continue;
      if (k.startsWith(ROOM_KEY_V2_PREFIX)) {
        const rest = k.slice(ROOM_KEY_V2_PREFIX.length);
        const sep = rest.lastIndexOf(":");
        if (sep > 0) {
          const chatId = rest.slice(0, sep);
          const ver = Number(rest.slice(sep + 1)) || 1;
          rooms[`${chatId}:v${ver}`] = bytesToBase64(raw);
        }
      } else if (k.startsWith(ROOM_KEY_PREFIX)) {
        const chatId = k.slice(ROOM_KEY_PREFIX.length);
        const tag = `${chatId}:v1`;
        if (!rooms[tag]) rooms[tag] = bytesToBase64(raw);
      }
      raw.fill(0);
    } catch {}
  }

  for (const [memKey, key] of roomKeyMemory.entries()) {
    if (rooms[memKey]) continue;
    try {
      const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
      if (raw.byteLength === 32) {
        rooms[memKey] = bytesToBase64(raw);
      }
      raw.fill(0);
    } catch {}
  }
  return rooms;
}

export async function fetchCloudKeyVaultStatus(): Promise<{
  hasBackup: boolean;
  roomCount: number;
  updatedAt: number;
  encryptedVault?: string;
  keySalt?: string;
}> {
  const res = await apiFetch<{
    has_backup?: boolean;
    backup?: {
      encrypted_vault?: string;
      key_salt?: string;
      room_count?: number;
      updated_at?: number;
    } | null;
  }>("/api/e2ee/backup");
  const b = res.backup;
  return {
    hasBackup: Boolean(res.has_backup && b?.encrypted_vault && b?.key_salt),
    roomCount: Number(b?.room_count || 0),
    updatedAt: Number(b?.updated_at || 0),
    encryptedVault: b?.encrypted_vault,
    keySalt: b?.key_salt,
  };
}

export async function backupRoomKeysToCloudVault(passphrase: string): Promise<{
  roomCount: number;
  updatedAt: number;
}> {
  const localRooms = await collectAllLocalRoomKeys();
  const mergedRooms: Record<string, string> = {};
  try {
    const existing = await fetchCloudKeyVaultStatus();
    if (existing.hasBackup && existing.encryptedVault && existing.keySalt) {
      const prevRooms = await decryptRoomKeysVaultV3(existing.encryptedVault, existing.keySalt, passphrase);
      Object.assign(mergedRooms, prevRooms);
    }
  } catch {}
  Object.assign(mergedRooms, localRooms);

  const payload = await encryptRoomKeysVaultV3(mergedRooms, passphrase);
  const res = await apiFetch<{ room_count?: number; updated_at?: number }>("/api/e2ee/backup", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return {
    roomCount: Number(res.room_count ?? payload.room_count),
    updatedAt: Number(res.updated_at || Date.now()),
  };
}

export async function restoreRoomKeysFromCloudVault(passphrase: string): Promise<{
  restoredCount: number;
}> {
  const status = await fetchCloudKeyVaultStatus();
  if (!status.hasBackup || !status.encryptedVault || !status.keySalt) {
    throw new Error("Tài khoản này chưa có bản sao lưu khóa phòng trên đám mây.");
  }
  const rooms = await decryptRoomKeysVaultV3(status.encryptedVault, status.keySalt, passphrase);
  const maxVerByChat = new Map<string, number>();
  let restoredCount = 0;

  for (const [entryKey, rawB64] of Object.entries(rooms)) {
    const sep = entryKey.lastIndexOf(":v");
    if (sep <= 0 || !rawB64) continue;
    const chatId = entryKey.slice(0, sep);
    const ver = Number(entryKey.slice(sep + 2));
    if (!chatId || !Number.isFinite(ver) || ver < 1) continue;
    const rawBytes = base64ToBytes(rawB64);
    if (rawBytes.byteLength !== 32) continue;
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      toBuf(rawBytes),
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
    rawBytes.fill(0);
    await storeVersionKey(chatId, ver, cryptoKey);
    const prevMax = maxVerByChat.get(chatId) || 0;
    if (ver > prevMax) maxVerByChat.set(chatId, ver);
    roomStatusMemory.set(chatId, "verified");
    restoredCount += 1;
  }

  for (const [chatId, maxVer] of maxVerByChat.entries()) {
    roomCurrentVersion.set(chatId, maxVer);
    roomPeerSyncedSession.delete(`${chatId}:v${maxVer}`);
  }

  try {
    const db = await openKeystore();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(KEYSTORE_STORE, "readwrite");
      const st = tx.objectStore(KEYSTORE_STORE);
      const cursorReq = st.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const k = String(cursor.key);
        if (k.startsWith(CHAIN_V3_PREFIX) || k.startsWith(MK_V3_PREFIX)) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}

  return { restoredCount };
}
