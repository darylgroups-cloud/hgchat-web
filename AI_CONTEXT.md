<!-- HGCHAT_WEB_AI_CTX_START -->
# AI_CONTEXT — HG CHAT (Web + Rust Cloudflare Worker)

## 1. Định vị dự án
- **Thư mục cục bộ:** `~/Desktop/rustgram`
- **GitHub Remote:** `https://github.com/darylgroups-cloud/hgchat-web.git` (nhánh `main`)
- **Repo đồng hành (Android):** `~/Desktop/hgchat-android` (`https://github.com/darylgroups-cloud/hgchat-android.git`)
- **Hạ tầng:** Cloudflare Workers (`workers-rs`), D1 SQLite, R2 Storage, Durable Objects, WebAssembly (`proto-wasm`).

## 2. Luồng E2EE v3 & Đồng bộ đa thiết bị
- Tiền tố bản mã văn bản: `hg_e2ee:v3:<ver>:<uid_b64u>:<dev_b64u>:<idx>:<iv_b64>:<cipher_b64>` (AAD = header).
- Tiền tố bản mã tệp: `hg_e2ee_file:v2:<ver>:<iv_b64>:<cipher_b64>` (bọc JSON khóa tệp 32-byte + IV gốc, giải mã theo từng chunk 6MB).
- Khi `GET /api/chats/:id/e2ee-key` trả về `has_existing_room_key: true`, client tuyệt đối không tự sinh `roomKey` mới mà chuyển sang trạng thái `pending` chờ thiết bị đang giữ khóa gửi phong bì qua `syncPeerEnvelopesWithExistingKey`.
- Chỉ commit trạng thái Ratchet (`chain_v3:`, `mk_v3:`) vào IndexedDB sau khi `crypto.subtle.decrypt` thành công.

## 3. Quy ước thao tác dành cho AI
1. Luôn đọc mã nguồn thực tế qua Python + `pbcopy` trước khi vá file; tuyệt đối không đoán tên hàm hay số dòng.
2. Mọi lệnh Terminal gửi cho người dùng chạy trên macOS Zsh **không được chứa dòng comment `#` ở cấp shell** (Zsh sẽ báo `command not found: #`).
3. Luôn chạy `npx tsc --noEmit` (và `cargo check` nếu sửa `worker/`) trước khi `npm run deploy`.
4. Sau mỗi đợt nâng cấp được xác nhận, cập nhật đồng thời `CHANGELOG.md`, `PROJECT_MANUAL.md` và `AI_CONTEXT.md`.
<!-- HGCHAT_WEB_AI_CTX_END -->
