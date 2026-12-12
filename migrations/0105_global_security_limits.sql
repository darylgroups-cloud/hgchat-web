-- Rate limiting & Honeypot IP Ban đồng bộ toàn cầu trên D1
CREATE TABLE IF NOT EXISTS security_rate_limits (
  rate_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_rate_limits_exp ON security_rate_limits(expires_at);

CREATE TABLE IF NOT EXISTS security_ip_bans (
  ip TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT 'honeypot',
  banned_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_ip_bans_until ON security_ip_bans(banned_until);
