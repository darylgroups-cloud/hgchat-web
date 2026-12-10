# Nhật ký cập nhật HG CHAT (Web & Worker)

<!-- HGCHAT_WEB_CHANGELOG_20261210_START -->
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
