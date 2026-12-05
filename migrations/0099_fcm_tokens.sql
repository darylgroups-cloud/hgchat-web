CREATE TABLE IF NOT EXISTS fcm_tokens (
  user_id TEXT NOT NULL,
  fcm_token TEXT PRIMARY KEY,
  device_name TEXT DEFAULT "Android App",
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens(user_id);
