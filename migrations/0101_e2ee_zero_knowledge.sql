-- Kho khóa công khai ECDH P-256 & bản sao lưu khóa riêng đã bọc PBKDF2-AES-GCM-256 bằng PIN người dùng
CREATE TABLE IF NOT EXISTS user_e2ee_keys (
  user_id TEXT PRIMARY KEY,
  public_jwk TEXT NOT NULL,
  encrypted_private_jwk TEXT NOT NULL DEFAULT '',
  key_salt TEXT NOT NULL DEFAULT '',
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- Khóa đối xứng AES-GCM-256 của từng phòng chat được bọc riêng cho từng thành viên (Server không thể giải mã)
CREATE TABLE IF NOT EXISTS chat_room_keys (
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  wrapped_room_key TEXT NOT NULL,
  ephemeral_pub_jwk TEXT NOT NULL DEFAULT '',
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_room_keys_user ON chat_room_keys(user_id, chat_id);
