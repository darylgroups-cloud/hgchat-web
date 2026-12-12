# HG CHAT — Web PWA & Cloudflare Edge Backend

Real-time end-to-end encrypted messaging and WebRTC audio/video calling platform built with React, TypeScript, WebAssembly (`hg-proto`), and Cloudflare Workers (Rust) + Durable Objects.

## Architecture
- **Frontend (`src/`):** React 18 + TypeScript + Vite + Tailwind CSS PWA with encrypted Dexie/IndexedDB offline cache, outbox queue, and Vietnamese accent-insensitive local search.
- **Client Binary Framing (`proto-wasm/`):** Rust crate compiled to `public/hg_proto.wasm` (`X25519 ECDH + ChaCha20-Poly1305 AEAD`).
- **Zero-Knowledge E2EE & Cloud Key Vault (`src/lib/e2ee.ts`):** Per-device `ECDH P-256` keys, `v3` Forward Secrecy Ratchet (`HKDF-SHA256` + `HMAC-SHA256`, historical backfill up to 10,000 messages), TOFU 60-digit safety fingerprint, chunked `6MB` `AES-GCM-256` file encryption, and cross-platform **Cloud Key Vault (`HGK1-`)** (`PBKDF2-HMAC-SHA256` 600,000 iterations + `AES-GCM-256`, AAD `hg_vault:v3`) via `/api/e2ee/backup`.
- **Edge Backend & Global Security (`worker/`):** Rust Cloudflare Worker (`workers-rs`), Durable Objects (`ChatRoom`), D1 SQLite, R2 presigned media storage, Web Push (VAPID), FCM HTTP v1, and D1-backed global rate limiting & honeypot IP bans with hourly cron cleanup.
- **Automated Tests (`tests/`, `worker/src/`):** Vitest cross-platform E2EE v3 & `HGK1-` vault vectors shared with Android JUnit, Vietnamese search tests, and Rust `hg-proto`/security tests.

## Quick Start
1. `npm install`
2. `cp wrangler.example.toml wrangler.toml && cp .env.example .env`
3. Initialize D1 (`schema.sql`, `schema_r2.sql`) and apply migrations in `migrations/` (`0003` through `0105_global_security_limits.sql`).
4. Set Worker secrets: `FIREBASE_SERVICE_ACCOUNT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`.
5. Verify & deploy:
   ```bash
   npm test
   (cd worker && cargo check && cargo test --lib)
   npm run deploy
   ```

## License
MIT — see `LICENSE`.
