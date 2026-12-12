# HG CHAT — Web PWA & Cloudflare Edge Backend

Real-time end-to-end encrypted messaging and WebRTC audio/video calling platform built with React, TypeScript, WebAssembly (`hg-proto`), and Cloudflare Workers (Rust) + Durable Objects.

## Architecture

- **Frontend (`src/`):** React 18 + TypeScript + Vite + Tailwind CSS PWA with IndexedDB offline outbox and tab state caching.
- **Client Binary Framing (`proto-wasm/`):** Rust crate compiled to `public/hg_proto.wasm` implementing binary WebSocket framing (`X25519 ECDH + ChaCha20-Poly1305 AEAD`).
- **Zero-Knowledge E2EE (`src/lib/e2ee.ts`):** Per-device `ECDH P-256` identity keys (non-extractable in IndexedDB), `v3` Forward Secrecy Ratchet (`HKDF-SHA256` + `HMAC-SHA256` per-message key rotation), TOFU 60-digit safety fingerprint, and chunked `6MB` `AES-GCM-256` file encryption.
- **Edge Backend (`worker/`):** Rust Cloudflare Worker (`workers-rs`) with Durable Objects (`ChatRoom` WebSocket Hibernation & WebRTC signaling), D1 SQLite, R2 presigned media storage, Web Push (VAPID), and FCM HTTP v1.

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment & Wrangler templates:**
   ```bash
   cp wrangler.example.toml wrangler.toml
   cp .env.example .env
   ```
   Fill in your Firebase credentials in `.env` and your Cloudflare D1/R2 IDs, `FIREBASE_PROJECT_ID`, `OWNER_EMAIL`, and `ALLOWED_ORIGIN` in `wrangler.toml`.

3. **Initialize Cloudflare D1 database & migrations:**
   ```bash
   npx wrangler d1 execute hgchat-db --remote --file=./schema.sql
   npx wrangler d1 execute hgchat-db --remote --file=./schema_r2.sql
   ```
   Apply all files in `migrations/` in numerical order (from `0003_contacts_and_push.sql` through `0103_e2ee_per_device_pro.sql`).

4. **Set Worker secrets:**
   ```bash
   npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
   npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_KEY
   ```

5. **Verify & Deploy:**
   ```bash
   npx tsc --noEmit
   cd worker && cargo check && cd ..
   npm run deploy
   ```

## Project Structure

- `src/App.tsx` & `src/components/` — Main UI shell and modular views (`AppSidebar`, `ChatMainArea`, `ChatHeader`, `ChatMessageList`, `ChatComposer`, `RoomDrawer`, `SafetyModal`).
- `src/hooks/useChatRealtime.ts` & `src/hooks/useAppActions.ts` — Real-time Inbox/ChatRoom WebSocket orchestration, E2EE status sync (`verified`, `pending`, `key_changed`), offline outbox flush, and message actions.
- `src/lib/e2ee.ts` — Multi-device E2EE (v1–v3), atomic ratchet state commit, `evictRoomKey`, and `resetAllRoomRatchetAndKeys`.
- `src/features/settings/SettingsModal.tsx` — Theme, disappearing messages, TOTP 2FA, 6-digit PIN, session management, and E2EE key re-sync.
- `src/features/call/` — Modular 1-to-1 and group WebRTC/SFU audio & video calling (`CallModal.tsx`, `CallModalView.tsx`, `SfuVideoTile.tsx`, `callHelpers.ts`).
- `worker/src/routes/`, `worker/src/push.rs` & `worker/src/realtime/` — Modular REST APIs (`api.rs`, `api_account.rs`, `api_chats.rs`, `api_media.rs`, `api_social_calls.rs`), E2EE push preview masking & FCM/WebPush delivery (`push.rs`), and Durable Object WebSocket rooms.
- `migrations/` — D1 schema migrations including per-device E2EE key tables (`0101`–`0103`).

## License

MIT — see `LICENSE`.
