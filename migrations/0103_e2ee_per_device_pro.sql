-- Nâng cấp E2EE từ Per-User sang Per-Device Pro (hỗ trợ đa thiết bị & xoay khóa theo phiên bản)
ALTER TABLE chats ADD COLUMN current_key_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS e2ee_identity_keys_v2 (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id)
);

INSERT OR IGNORE INTO e2ee_identity_keys_v2 (user_id, device_id, device_name, public_key, key_version, updated_at)
SELECT
  k.user_id,
  COALESCE(
    (SELECT SUBSTR(d.id, LENGTH(k.user_id) + 2) FROM devices d
     WHERE d.user_id = k.user_id AND d.is_revoked = 0 ORDER BY d.last_active DESC LIMIT 1),
    'legacy-default'
  ),
  'Thiết bị cũ',
  k.public_key,
  k.key_version,
  k.updated_at
FROM e2ee_identity_keys k;

DROP TABLE IF EXISTS e2ee_identity_keys;
ALTER TABLE e2ee_identity_keys_v2 RENAME TO e2ee_identity_keys;

CREATE TABLE IF NOT EXISTS e2ee_room_keys_v2 (
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  encrypted_room_key TEXT NOT NULL,
  sender_id TEXT NOT NULL DEFAULT '',
  sender_device_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id, device_id, key_version)
);

INSERT OR IGNORE INTO e2ee_room_keys_v2 (chat_id, user_id, device_id, key_version, encrypted_room_key, sender_id, updated_at)
SELECT
  r.chat_id,
  r.user_id,
  COALESCE(
    (SELECT device_id FROM e2ee_identity_keys ik WHERE ik.user_id = r.user_id LIMIT 1),
    'legacy-default'
  ),
  r.key_version,
  r.encrypted_room_key,
  r.sender_id,
  r.updated_at
FROM e2ee_room_keys r;

DROP TABLE IF EXISTS e2ee_room_keys;
ALTER TABLE e2ee_room_keys_v2 RENAME TO e2ee_room_keys;
CREATE INDEX IF NOT EXISTS idx_e2ee_room_keys_lookup ON e2ee_room_keys(chat_id, user_id, device_id, key_version);

-- Dọn dẹp bảng cũ từ migration 0101
DROP TABLE IF EXISTS user_e2ee_keys;
DROP TABLE IF EXISTS chat_room_keys;
