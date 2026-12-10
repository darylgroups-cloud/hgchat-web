import fs from "node:fs";
import path from "node:path";

const TARGET = process.env.HG_TARGET_URL || "https://hgchat.darylgroups.workers.dev";
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let passed = 0;
let failed = 0;

function check(ok, label, detail = "") {
  if (ok) {
    passed++;
    console.log(`✅ [PASS] ${label}${detail ? " -> " + detail : ""}`);
  } else {
    failed++;
    console.log(`❌ [FAIL] ${label}${detail ? " -> " + detail : ""}`);
  }
}

function scanDirForSecrets(dir) {
  if (!fs.existsSync(dir)) return [];
  const hits = [];
  const pattern = /BEGIN PRIVATE KEY|TURN_API_TOKEN\s*[:=]|VAPID_PRIVATE_KEY\s*[:=]|CLOUDFLARE_API_TOKEN\s*[:=]|R2_SECRET_ACCESS_KEY\s*[:=]|sk-[a-zA-Z0-9]{20,}/;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "target", "build", ".wrangler", ".git"].includes(entry.name)) continue;
      hits.push(...scanDirForSecrets(full));
    } else {
      if (full.endsWith(".map")) hits.push(full);
      const txt = fs.readFileSync(full, "utf8");
      if (pattern.test(txt)) hits.push(full);
    }
  }
  return hits;
}

async function runAudit() {
  console.log(`=== KIỂM THỬ HẠ TẦNG HG CHAT: ${TARGET} ===\n`);

  const srcLeaks = scanDirForSecrets("src");
  const workerLeaks = scanDirForSecrets("worker");
  const distLeaks = scanDirForSecrets("dist");
  check(srcLeaks.length === 0, "Mã nguồn Frontend (src/) sạch secret", srcLeaks.join(", "));
  check(workerLeaks.length === 0, "Mã nguồn Backend Rust (worker/) sạch secret", workerLeaks.join(", "));
  check(distLeaks.length === 0, "Bản build đóng gói (dist/) sạch secret & không có .map", distLeaks.join(", "));

  const homeRes = await fetch(TARGET, {
    headers: { Origin: "https://evil-attacker.example.com", "User-Agent": BROWSER_UA },
  });
  check(homeRes.status === 200, "Trang chủ phản hồi HTTP 200", `status=${homeRes.status}`);
  check(homeRes.headers.get("x-frame-options") === "DENY", "Header X-Frame-Options: DENY");
  check(homeRes.headers.get("x-content-type-options") === "nosniff", "Header X-Content-Type-Options: nosniff");
  check(Boolean(homeRes.headers.get("strict-transport-security")), "Header Strict-Transport-Security bật HSTS");
  check(Boolean(homeRes.headers.get("content-security-policy")), "Header Content-Security-Policy tồn tại");

  const acao = homeRes.headers.get("access-control-allow-origin") || "";
  check(acao !== "https://evil-attacker.example.com" && acao !== "*", "Khóa chặt CORS với domain lạ", `ACAO=${acao}`);

  const protectedEndpoints = [
    ["GET", "/api/me"],
    ["GET", "/api/chats"],
    ["GET", "/api/e2ee/keys/me"],
    ["POST", "/api/calls/ring"],
  ];
  for (const [method, endpoint] of protectedEndpoints) {
    const res = await fetch(`${TARGET}${endpoint}`, {
      method,
      headers: { "Content-Type": "application/json", "User-Agent": BROWSER_UA },
      body: method === "POST" ? JSON.stringify({ chat_id: "test" }) : undefined,
    });
    check(res.status === 401, `Chặn truy cập không token: ${method} ${endpoint}`, `status=${res.status}`);
  }

  const wsRes = await fetch(`${TARGET}/ws/inbox`, {
    headers: { Upgrade: "websocket", Connection: "Upgrade", "User-Agent": BROWSER_UA },
  });
  check(wsRes.status === 401 || wsRes.status === 403, "Chặn kết nối WebSocket /ws/inbox thiếu token", `status=${wsRes.status}`);

  const rawTokens = (process.env.HG_BENCH_TOKENS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (rawTokens.length > 0) {
    const bt0 = Date.now();
    const iceRes = await Promise.all(
      rawTokens.map((tok) =>
        fetch(`${TARGET}/api/calls/ice-servers`, {
          headers: { Authorization: `Bearer ${tok}`, "User-Agent": BROWSER_UA },
        })
      )
    );
    const okCount = iceRes.filter((r) => r.status === 200).length;
    check(okCount === rawTokens.length, `Benchmark TURN ICE cho ${rawTokens.length} phiên gọi (${Date.now() - bt0}ms)`, `ok=${okCount}/${rawTokens.length}`);
  }

  console.log(`\n=== KẾT QUẢ: ${passed} ĐẠT / ${failed} LỖI ===`);
  if (failed > 0) process.exit(1);
}

runAudit().catch((err) => {
  console.error("Lỗi thực thi audit-live:", err);
  process.exit(1);
});
