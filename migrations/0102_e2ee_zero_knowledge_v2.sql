CREATE TABLE IF NOT EXISTS e2ee_identity_keys (
  user_id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  encrypted_private_key TEXT NOT NULL DEFAULT '',
  key_salt TEXT NOT NULL DEFAULT '',
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS e2ee_room_keys (
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  encrypted_room_key TEXT NOT NULL,
  sender_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_e2ee_room_keys_user ON e2ee_room_keys(user_id);
