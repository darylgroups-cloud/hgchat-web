# Nhật ký cập nhật HG CHAT (Web & Worker)

<!-- HGCHAT_WEB_CHANGELOG_20261210_START -->
## [2026-12-12 (Đợt 2)] — Cloud Key Vault HGK1-, Bảo mật D1 toàn cục, Tìm kiếm cục bộ & Bộ Test chéo nền tảng

### Tính năng mới (Added)
- **Cloud Key Vault Zero-Knowledge `HGK1-`** (`migrations/0104_e2ee_key_vault.sql`, `api_account.rs`, `src/lib/e2ee.ts`, `SettingsModal.tsx`): Bảng D1 `e2ee_key_backups`, API `GET/PUT/DELETE /api/e2ee/backup`, mã hóa & gộp toàn bộ khóa phòng bằng PBKDF2-HMAC-SHA256 (600.000 vòng) + AES-GCM-256 (`v3:pbkdf2:`, AAD `"hg_vault:v3"`), đồng bộ chéo Web ↔ Android.
- **Rate Limiting & Honeypot IP Ban toàn cục trên D1** (`migrations/0105_global_security_limits.sql`, `middleware/security.rs`, `lib.rs`): Đồng bộ toàn cục qua D1 (`security_rate_limits`, `security_ip_bans`) cho Honeypot (15p), Bot scanner (5p), `2fa:`, `vault_w:`, `vault_r:`, `msg:`, `turn:` kèm dọn rác tự động trong Cron hàng giờ.
- **Tìm kiếm tin nhắn cục bộ không dấu** (`src/lib/offlineDb.ts`, `RoomDrawer.tsx`): Tìm kiếm tiếng Việt không phân biệt dấu trên kho Dexie đã giải mã theo *Phòng này* hoặc *Tất cả phòng*.
- **Kiểm thử tự động** (`tests/`, `worker/src/`): Vitest đối chiếu test vector `e2ee_v3_vectors.json` & `vault_v3_vectors.json` chung với Android, `tests/search.test.ts` và Rust unit test (`hg_proto`, `security`).

### Sửa lỗi & Tối ưu (Fixed & Improved)
- **Mở khóa lịch sử Ratchet v3** (`src/lib/e2ee.ts`): Hỗ trợ `isHistoricalBackfill` (tối đa 10.000 tin, chỉ cache 64 khóa gần nhất) không làm lệch `chain_v3` hiện tại.

### Lịch sử commit đợt này
- `4624d9e` (2026-12-12) — feat(search): add accent-insensitive client-side message search on Dexie cache
- `317c471` (2026-12-12) — feat(security): move sensitive rate limits and honeypot IP bans to global D1 state
- `f30935d` (2026-12-12) — feat(e2ee): add Zero-Knowledge HGK1- Cloud Key Vault and historical ratchet backfill
- `5372eb1` (2026-12-12) — test(e2ee): add cross-platform E2EE v3 vectors and hg-proto unit tests

## [2026-12-12 (Đợt 1)] — Tái cấu trúc mô-đun Web, Worker & Chuẩn hóa định dạng Rust
### Tái cấu trúc & Tối ưu (Refactored)
- **Tách nhỏ giao diện & điều phối Web (`src/`):** Tách `src/App.tsx` (3.813 → 1.269 dòng) sang `src/hooks/useChatRealtime.ts` (điều phối WebSocket Inbox/ChatRoom, đồng bộ E2EE & outbox), `src/hooks/useAppActions.ts`, `src/lib/appHelpers.ts` và các component giao diện trong `src/components/`.
- **Tách mô-đun cuộc gọi (`src/features/call/`):** Tách `CallModal.tsx` sang `CallModalView.tsx`, `SfuVideoTile.tsx` và `callHelpers.ts`.
- **Tách tầng Route khỏi Service trên Edge Worker (`worker/src/`):** Chia `routes/api.rs` (2.757 → 414 dòng) thành `api_account.rs`, `api_chats.rs`, `api_media.rs`, `api_social_calls.rs`; chuyển logic nhận diện tiền tố `hg_e2ee:` và định dạng thông báo đẩy (`format_message_preview`, `build_message_push_payload`) sang `worker/src/push.rs`.
- **Định dạng chuẩn Rust:** Chuẩn hóa toàn bộ 12 file nguồn trong `worker/src/` bằng `cargo fmt`.

### Lịch sử commit gần nhất
- `f30d436` (2026-12-12) — Format Rust worker codebase with cargo fmt
- `869fed0` (2026-12-12) — Extract realtime socket and E2EE orchestration into useChatRealtime hook
- `d7cca8c` (2026-12-12) — Move E2EE push preview formatting into push service
- `aa9ece3` (2026-12-12) — Refactor Web frontend and Cloudflare Worker routes into modular files

## [2026-12-10] — Gia cố E2EE v3 Forward Secrecy & Công cụ đồng bộ khóa Web

### Tính năng mới (Added)
- **Nút Đồng bộ lại khóa E2EE trên Web (`src/features/settings/SettingsModal.tsx`, `src/lib/e2ee.ts`):** Bổ sung hàm `resetAllRoomRatchetAndKeys()` và nút thao tác nhanh trong mục *Cài đặt → Khóa E2EE & Bảo mật*, cho phép xóa toàn bộ cache `chain_v3` / `mk_v3` bị lệch nhịp và nạp lại khóa phòng chuẩn từ server mà vẫn giữ nguyên cặp khóa định danh ECDH P-256.
- **Mật mã hóa đầu cuối đa thiết bị (`migrations/0103_e2ee_per_device_pro.sql`):** Hỗ trợ phân phối phong bì khóa phòng độc lập cho từng cặp `(user_id, device_id)` giữa trình duyệt Web và ứng dụng Android.

### Sửa lỗi & Tối ưu (Fixed & Improved)
- **Ghi nguyên tử trạng thái Ratchet (`src/lib/e2ee.ts`):** Sửa lỗi `decryptMessageForChat` ghi đè `chain_v3` và `mk_v3` vào IndexedDB trước khi kiểm tra giải mã thành công; bổ sung cơ chế tự động xóa cache khóa lỗi và tải lại khóa mới từ server (`allowRetry`) khi phát hiện lệch phiên.
- **Dọn sạch khóa Ratchet khi xóa/đặt lại phòng (`evictRoomKey`):** Xóa triệt để các khóa `chain_v3:<chatId>:*` và `mk_v3:<chatId>:*` trong IndexedDB để tránh xung đột bộ đếm tin nhắn khi mở lại cuộc trò chuyện 1-1 dùng lại `chat_id` cũ.
- **Che nội dung thông báo đẩy (`worker/src/routes/api.rs`):** Nhận diện tiền tố `hg_e2ee:v3:` để hiển thị nhãn thông báo an toàn trên màn hình khóa thay vì lộ chuỗi bản mã thô.

### Lịch sử commit gần nhất
- `f0a6424` (2026-12-10) — feat(e2ee): harden v3 forward-secrecy ratchet sync and settings key reset
- `418cc47` (2026-12-07) — refactor(security): remove Turnstile interstitial challenge to eliminate call latency
- `3cc14b0` (2026-12-05) — security: add edge browser challenge gate with HMAC-SHA1 PoW
- `2494889` (2026-12-05) — security: add honeypot IP ban, CSWSH origin guard, and 256KB payload cap
- `d8b952a` (2026-12-05) — security: unify WAF block reason to ACCESS_DENIED and add no-store cache headers
- `aa14fe2` (2026-12-05) — security: enforce zero-trust anti-bot WAF, strict R2 allowlist, and anti-phishing link guard
- `f50fd4e` (2026-12-05) — Community release: add example configs, MIT license & clean docs
<!-- HGCHAT_WEB_CHANGELOG_20261210_END -->
