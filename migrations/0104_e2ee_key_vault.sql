-- Cloud Key Vault Zero-Knowledge (HGK1-) đồng bộ khóa phòng E2EE khi đổi máy / đăng nhập lại
CREATE TABLE IF NOT EXISTS e2ee_key_backups (
  user_id TEXT PRIMARY KEY,
  encrypted_vault TEXT NOT NULL,
  key_salt TEXT NOT NULL,
  kdf TEXT NOT NULL DEFAULT 'pbkdf2-sha256-600000',
  vault_version INTEGER NOT NULL DEFAULT 3,
  room_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
