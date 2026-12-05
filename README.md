# HG CHAT - Web PWA & Cloudflare Edge Backend

Real-time messaging and WebRTC audio/video calling platform built with React, TypeScript, WebAssembly (hg-proto v1), and Cloudflare Workers + Durable Objects.

## Architecture
- Frontend (`src/`): React + TypeScript + Tailwind CSS PWA with IndexedDB offline outbox and tab state caching.
- Client Crypto (`proto-wasm/`): Rust crate compiled to `public/hg_proto.wasm` implementing end-to-end encrypted binary framing (X25519 ECDH + ChaCha20-Poly1305 AEAD).
- Edge Backend (`worker/`): Rust Cloudflare Worker with Durable Objects (`ChatRoom` WebSocket Hibernation), D1 SQLite, R2 presigned media storage, Web Push (VAPID), and FCM HTTP v1.

## Quick Start
1. Install dependencies: `npm install`
2. Copy configuration templates and fill in your credentials: `cp wrangler.example.toml wrangler.toml && cp .env.example .env`
3. Initialize Cloudflare D1 database: `npx wrangler d1 execute hgchat-db --remote --file=./schema.sql`
4. Set Worker secrets (`FIREBASE_SERVICE_ACCOUNT`, `VAPID_PRIVATE_KEY`) via `npx wrangler secret put <KEY>`
5. Build and deploy: `npx tsc --noEmit && npm run build && npx wrangler deploy`
