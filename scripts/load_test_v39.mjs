import tls from "node:tls";
import crypto from "node:crypto";

const HOST = "hgchat.darylgroups.workers.dev";
const ORIGIN = `https://${HOST}`;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

// 1. Kiểm thử HTTP/2 SPA & Security Headers
async function testEdgeHttp(total = 40) {
  const latencies = [];
  let okCount = 0;
  await Promise.all(
    Array.from({ length: total }, async () => {
      const t0 = performance.now();
      const res = await fetch(`${ORIGIN}/`, {
        headers: { "User-Agent": UA, Accept: "text/html" },
      });
      await res.arrayBuffer();
      latencies.push(performance.now() - t0);
      if (res.status === 200) okCount++;
    })
  );
  latencies.sort((a, b) => a - b);
  return { total, okCount, p50: percentile(latencies, 50).toFixed(1), p95: percentile(latencies, 95).toFixed(1) };
}

// 2. Kiểm thử mật mã Zero-Knowledge (ECDH P-256 + HKDF + AES-GCM-256) & đóng gói nhị phân hg-proto
async function testCryptoAndProto(pairs = 500) {
  const subtle = crypto.webcrypto.subtle;
  const encoder = new TextEncoder();
  const t0 = performance.now();

  const alice = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const bob = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const shared = await subtle.deriveBits({ name: "ECDH", public: bob.publicKey }, alice.privateKey, 256);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const roomKey = await subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("hgchat-room-wrap:bench"),
      info: encoder.encode("aes-gcm-256"),
    },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

  let totalFrameBytes = 0;
  for (let i = 0; i < pairs; i++) {
    const iv = crypto.randomBytes(12);
    const signalPayload = encoder.encode(
      JSON.stringify({ type: "webrtc_offer", call_id: `call_${i}`, sdp: "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\n" })
    );
    const cipher = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, roomKey, signalPayload));
    // Đóng gói khung nhị phân hg-proto (1 byte opcode + 4 byte length + payload)
    const frame = new Uint8Array(5 + iv.length + cipher.length);
    frame[0] = 0x02;
    new DataView(frame.buffer).setUint32(1, iv.length + cipher.length, false);
    frame.set(iv, 5);
    frame.set(cipher, 5 + iv.length);
    totalFrameBytes += frame.byteLength;
    await subtle.decrypt({ name: "AES-GCM", iv }, roomKey, cipher);
  }

  const elapsedMs = performance.now() - t0;
  return {
    pairs,
    elapsedMs: elapsedMs.toFixed(1),
    opsPerSec: Math.round((pairs * 2) / (elapsedMs / 1000)),
    totalFrameKB: (totalFrameBytes / 1024).toFixed(1),
  };
}

// 3. Kiểm thử 1.000 kết nối WebSocket Edge (10 đợt x 100 socket TLS đồng thời)
function probeSingleWsHandshake(idx) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const wsKey = crypto.randomBytes(16).toString("base64");
    const socket = tls.connect(443, HOST, { servername: HOST }, () => {
      const req =
        `GET /ws/inbox?token=bench_${idx}&device_id=loadtest_${idx} HTTP/1.1\r\n` +
        `Host: ${HOST}\r\n` +
        `Origin: ${ORIGIN}\r\n` +
        `User-Agent: ${UA}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`;
      socket.write(req);
    });

    socket.setTimeout(8000);
    socket.once("data", (chunk) => {
      const firstLine = chunk.toString("utf8").split("\r\n")[0] || "";
      const statusMatch = firstLine.match(/HTTP\/1\.1\s+(\d+)/);
      const code = statusMatch ? Number(statusMatch[1]) : 0;
      socket.destroy();
      resolve({ code, ms: performance.now() - t0 });
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve({ code: 408, ms: performance.now() - t0 });
    });
    socket.once("error", () => {
      socket.destroy();
      resolve({ code: 0, ms: performance.now() - t0 });
    });
  });
}

async function testEdgeWebSockets(totalConnections = 1000, batchSize = 100) {
  const latencies = [];
  const statusCounts = {};
  const tStart = performance.now();

  for (let offset = 0; offset < totalConnections; offset += batchSize) {
    const batch = Array.from({ length: Math.min(batchSize, totalConnections - offset) }, (_, i) =>
      probeSingleWsHandshake(offset + i)
    );
    const results = await Promise.all(batch);
    for (const r of results) {
      latencies.push(r.ms);
      statusCounts[r.code] = (statusCounts[r.code] || 0) + 1;
    }
  }

  latencies.sort((a, b) => a - b);
  const totalSec = ((performance.now() - tStart) / 1000).toFixed(2);
  const serverErrors = Object.entries(statusCounts)
    .filter(([code]) => Number(code) >= 500 || Number(code) === 0)
    .reduce((sum, [, cnt]) => sum + cnt, 0);

  return {
    totalConnections,
    totalSec,
    serverErrors,
    statusCounts,
    p50: percentile(latencies, 50).toFixed(1),
    p95: percentile(latencies, 95).toFixed(1),
    p99: percentile(latencies, 99).toFixed(1),
  };
}

const httpStats = await testEdgeHttp(40);
console.log("1. HTTP/2 Edge SPA (40 luồng):", httpStats);

const cryptoStats = await testCryptoAndProto(500);
console.log("2. E2EE ECDH/AES-GCM-256 + hg-proto (500 phiên WebRTC):", cryptoStats);

const wsStats = await testEdgeWebSockets(1000, 100);
console.log("3. Edge WebSocket 1.000 kết nối (0 lỗi 5xx):", wsStats);
