import fs from "node:fs";
import path from "node:path";

const TARGET = "https://hgchat.darylgroups.workers.dev";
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
  const pattern = /BEGIN PRIVATE KEY|TURN_API_TOKEN\s*[:=]|e96fe956740f|802d2c102aeb|3498d4f15593|VAPID_PRIVATE_KEY\s*[:=]|Y0gkfrX5L_k9|CLOUDFLARE_API_TOKEN\s*[:=]|sk-[a-zA-Z0-9]{20,}/;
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
  console.log("=== 1. QUET LO SECRET & SOURCE MAP TRONG MA NGUON & BAN BUILD ===");
  const srcLeaks = scanDirForSecrets("src");
  const workerLeaks = scanDirForSecrets("worker");
  const distLeaks = scanDirForSecrets("dist");
  check(srcLeaks.length === 0, "Ma nguon Frontend (src/) sach secret", srcLeaks.join(", "));
  check(workerLeaks.length === 0, "Ma nguon Backend Rust (worker/) sach secret", workerLeaks.join(", "));
  check(distLeaks.length === 0, "Ban build dong goi (dist/) sach secret & khong co .map", distLeaks.join(", "));

  console.log("\n=== 2. KIEM TRA SECURITY HEADERS & KHOA CORS (TRANG CHU & API) ===");
  const homeRes = await fetch(TARGET, {
    headers: { Origin: "https://evil-clone-site.example" }
  });
  check(homeRes.status === 200, "Trang chu phan hoi HTTP 200", `Status ${homeRes.status}`);
  check(homeRes.headers.get("x-frame-options") === "DENY", "Trang chu co X-Frame-Options: DENY");
  check(homeRes.headers.get("x-content-type-options") === "nosniff", "Trang chu co X-Content-Type-Options: nosniff");
  check(Boolean(homeRes.headers.get("strict-transport-security")), "Trang chu co Strict-Transport-Security (HSTS)");
  check(Boolean(homeRes.headers.get("permissions-policy")), "Trang chu co Permissions-Policy");
  const csp = homeRes.headers.get("content-security-policy") || "";
  check(Boolean(csp) && !csp.includes("unsafe-inline"), "CSP nghiem ngat, khong chua unsafe-inline");
  const allowOrigin = homeRes.headers.get("access-control-allow-origin") || "";
  check(
    allowOrigin === "https://hgchat.darylgroups.workers.dev",
    "Khoa CORS chan ten mien la",
    `Allow-Origin = ${allowOrigin}`
  );

  console.log("\n=== 3. KIEM TRA CHAN TRUY CAP TRAI PHEP & TOKEN GIA ===");
  const unauthMe = await fetch(`${TARGET}/api/me`, {
    headers: { Origin: "https://evil-clone-site.example" }
  });
  check(unauthMe.status === 401, "Chan /api/me khi thieu token (401)", `Status ${unauthMe.status}`);
  check(
    unauthMe.headers.get("access-control-allow-origin") === "https://hgchat.darylgroups.workers.dev",
    "Rust API khoa CORS dung origin"
  );

  const fakeJwt = await fetch(`${TARGET}/api/chats`, {
    headers: { Authorization: "Bearer header.payload.fakesignature" }
  });
  check(fakeJwt.status === 401, "Chan /api/chats voi JWT gia mao (401)", `Status ${fakeJwt.status}`);

  const unauthTurn = await fetch(`${TARGET}/api/calls/ice-servers`, { method: "POST" });
  check(unauthTurn.status === 401, "Chan xin ve TURN 4G khi chua dang nhap (401)", `Status ${unauthTurn.status}`);

  const unauthWs = await fetch(`${TARGET}/ws/chat/chat_test?token=invalid_token`);
  check(unauthWs.status === 401, "Chan ket noi WebSocket trai phep (401)", `Status ${unauthWs.status}`);

  console.log(`\n=== KET QUA TONG HOP: ${passed} DAT / ${failed} LOI ===`);
  if (failed > 0) process.exit(1);
}

runAudit().catch((err) => {
  console.error("Loi khi chay kiem thu:", err);
  process.exit(1);
});
