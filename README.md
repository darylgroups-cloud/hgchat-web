# HG CHAT - Web PWA & Cloudflare Edge Backend

Real-time messaging and WebRTC audio/video calling platform built with React, TypeScript, WebAssembly (hg-proto v1), and Cloudflare Workers + Durable Objects.

## Architecture
- Frontend (`src/`): React + TypeScript + Tailwind CSS PWA with IndexedDB offline outbox and tab state caching.
- Client Crypto (`proto-wasm/`): Rust crate compiled to `public/hg_proto.wasm` implementing end-to-end encrypted binary framing (X25519 ECDH + ChaCha20-Poly1305 AEAD).
- Edge Backend (`worker/`): Rust Cloudflare Worker with Durable Objects (`ChatRoom` WebSocket Hibernation), D1 SQLite, R2 presigned media storage, Web Push (VAPID), and FCM HTTP v1.

## Quick Start
1. Install dependencies: `npm install`
2. Copy configuration templates and fill in your credentials: `cp wrangler.example.toml wrangler.toml && cp .env.example .env`
3. Initialize Cloudflare D1 database: `npx wrangler d1 execute hgchat-db --remote --file=./schema.sql`
4. Set Worker secrets (`FIREBASE_SERVICE_ACCOUNT`, `VAPID_PRIVATE_KEY`) via `npx wrangler secret put <KEY>`
5. Build and deploy: `npx tsc --noEmit && npm run build && npx wrangler deploy`

---

<!-- HGCHAT_WEB_ARCH_START -->
## Kiến trúc hệ thống & Bản đồ mã nguồn (Web + Cloudflare Rust Worker)

### 1. Tổng quan công nghệ & Liên kết đa nền tảng
- **Repository Web & Backend:** `https://github.com/darylgroups-cloud/hgchat-web` (`~/Desktop/rustgram`)
- **Repository Android Native:** `https://github.com/darylgroups-cloud/hgchat-android` (`~/Desktop/hgchat-android`)
- **Production Endpoint:** `https://hgchat.darylgroups.workers.dev`
- **Frontend Stack:** React 18, TypeScript, Vite, Tailwind CSS, IndexedDB (`offlineDb.ts`, `hgchat_keystore_v1`), WebAssembly binary protocol (`proto-wasm/lib.rs` -> `public/hg_proto.wasm`).
- **Backend Stack:** Cloudflare Workers viết bằng Rust (`workers-rs`), Cloudflare D1 (SQLite), Cloudflare R2 (lưu trữ media phân mảnh 6MB), Durable Objects (`chat_room.rs` quản lý WebSocket & tín hiệu WebRTC), Web Push VAPID.

### 2. Bản đồ thư mục trọng yếu
- `src/App.tsx`: Điều phối phòng chat thời gian thực, gửi/sửa/thu hồi/xóa tin nhắn, trạng thái đã xem, chỉ báo trạng thái E2EE (`verified`, `pending`, `key_changed`).
- `src/lib/e2ee.ts`: Lõi mật mã Zero-Knowledge đa thiết bị (`hg_e2ee:v1:`, `v2:`, `v3:`):
  - Khóa định danh thiết bị **ECDH P-256** không thể xuất (`extractable: false`) lưu trong IndexedDB (`identity_ecdh_pub_v2`, `identity_ecdh_priv_v2`).
  - **Forward Secrecy Ratchet (`v3`):** Dẫn xuất chuỗi khóa gửi riêng cho từng `(chatId, keyVersion, senderUserId, senderDeviceId)` qua `HKDF-SHA256` và xoay khóa từng tin nhắn bằng `HMAC-SHA256` (`RATCHET_EPOCH_LIMIT = 50` tự động xoay epoch).
  - **Chống MITM (TOFU Key Pinning):** Ghim khóa công khai từng thiết bị (`pin_dev:<userId>:<deviceId>`) và tính mã xác minh 60 chữ số SHA-256 (`computeChatSafetyFingerprint`) đồng nhất 100% với ứng dụng Android.
  - **Mã hóa tệp lớn:** Chia nhỏ mỗi chunk `6MB` (`E2EE_FILE_CHUNK_SIZE`), mã hóa `AES-GCM-256` với IV biến thiên theo chỉ số chunk (`deriveChunkIv`) tương thích R2 Multipart Upload.
  - **Atomic Ratchet & Recovery:** Chỉ lưu `chain_v3:` và `mk_v3:` vào IndexedDB **sau khi** `AES-GCM` giải mã thành công; hỗ trợ `evictRoomKey(chatId)` dọn sạch toàn bộ khóa phiên khi xóa phòng và `resetAllRoomRatchetAndKeys()` làm mới cache khóa mà không làm đổi khóa định danh thiết bị.
- `src/features/settings/SettingsModal.tsx`: Cài đặt hồ sơ, giao diện Sáng/Tối (`src/lib/theme.ts`), thời gian tự hủy mặc định (`1`, `7`, `29` ngày), quyền nhắn tin/gọi, bật/tắt GPS, Web Push & chuông thử (`src/lib/push.ts`), TOTP 2FA, mã PIN 6 số, quản lý/thu hồi phiên thiết bị và nút **Đồng bộ lại khóa E2EE**.
- `src/features/call/CallModal.tsx` & `src/lib/callTelemetry.ts`: Cuộc gọi thoại & video WebRTC 1-1 qua Durable Objects signaling.
- `src/lib/hgProto.ts` & `proto-wasm/lib.rs`: Đóng gói/giải mã khung nhị phân `hg-proto` tối ưu băng thông WebSocket.
- `worker/src/routes/api.rs`: REST API định danh, quản lý khóa công khai thiết bị (`/api/e2ee/keys/me`, `/api/e2ee/keys/batch`), phân phối phong bì khóa phòng (`/api/chats/:id/e2ee-key`), che nội dung push notification cho bản mã `hg_e2ee:v3:`.
- `worker/src/realtime/chat_room.rs` & `worker/src/realtime/hg_proto.rs`: Durable Object xử lý kết nối WebSocket đa thiết bị, phát sự kiện tin nhắn, typing, read receipt và tín hiệu cuộc gọi.
- `migrations/0101_e2ee_zero_knowledge.sql` -> `0103_e2ee_per_device_pro.sql`: Lược đồ D1 lưu khóa công khai theo từng thiết bị và bảng `chat_room_keys` theo từng cặp `(chat_id, user_id, device_id, key_version)`.

### 3. Quy tắc bất biến khi nâng cấp mã nguồn
1. **Không phá vỡ giao thức nhị phân & media:** Giữ nguyên định dạng gói tin `hg_proto` và luồng upload R2 chunk 6MB để duy trì tương thích ngược với bản Android.
2. **Bảo toàn khóa định danh:** Không tự động xóa `identity_ecdh_priv_v2` khi đồng bộ lại khóa phòng, tránh gây cảnh báo thay đổi mã bảo mật giả cho đối phương.
3. **Lệnh kiểm tra & triển khai (macOS Zsh):**
   - Kiểm tra & Deploy Cloudflare: `cd ~/Desktop/rustgram && npx tsc --noEmit && npm run build && npm run deploy`
   - Kiểm tra Rust Worker: `cd ~/Desktop/rustgram/worker && cargo check`
<!-- HGCHAT_WEB_ARCH_END -->
