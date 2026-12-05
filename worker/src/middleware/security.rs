use base64::{engine::general_purpose::STANDARD, Engine as _};
use hmac::{Hmac, Mac};
use sha1::Sha1;
use std::cell::RefCell;
use std::collections::HashMap;
use worker::{Env, Headers, Request, Response, Result};

type HmacSha1 = Hmac<Sha1>;

thread_local! {
    static RATE_BUCKETS: RefCell<HashMap<String, (i64, u32)>> = RefCell::new(HashMap::new());
}

pub fn now_ms() -> i64 {
    js_sys::Date::now() as i64
}

pub fn check_rate_limit(key: &str, max_hits: u32, window_ms: i64) -> bool {
    let now = now_ms();
    RATE_BUCKETS.with(|cell| {
        let mut map = cell.borrow_mut();
        if map.len() > 2000 {
            map.retain(|_, (start, _)| now - *start < window_ms);
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now - entry.0 >= window_ms {
            *entry = (now, 1);
            true
        } else if entry.1 < max_hits {
            entry.1 += 1;
            true
        } else {
            false
        }
    })
}

pub fn resolve_origin(req: &Request, env: &Env) -> String {
    let allowed = env
        .var("ALLOWED_ORIGIN")
        .map(|v| v.to_string())
        .unwrap_or_else(|_| "https://hgchat.darylgroups.workers.dev".to_string());
    let req_origin = req.headers().get("Origin").ok().flatten().unwrap_or_default();
    if req_origin == allowed || req_origin == "https://localhost" || req_origin.starts_with("http://localhost:") {
        req_origin
    } else {
        allowed
    }
}

pub fn apply_security_headers(mut resp: Response, origin: &str) -> Result<Response> {
    let h: &mut Headers = resp.headers_mut();
    h.set("Access-Control-Allow-Origin", origin)?;
    h.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")?;
    h.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Device-Id, X-Device-Name")?;
    h.set("Access-Control-Max-Age", "86400")?;
    h.set("X-Frame-Options", "DENY")?;
    h.set("X-Content-Type-Options", "nosniff")?;
    h.set("Referrer-Policy", "strict-origin-when-cross-origin")?;
    h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload")?;
    h.set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()")?;
    h.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups")?;
    h.set("Cross-Origin-Resource-Policy", "same-origin")?;
    h.set(
        "Content-Security-Policy",
        "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://*.r2.cloudflarestorage.com wss://*.workers.dev https://*.workers.dev https://api.bigdatacloud.net stun: turn: turns:; img-src 'self' data: blob: https: https://*.r2.cloudflarestorage.com; media-src 'self' blob: https://*.r2.cloudflarestorage.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval' https://apis.google.com; frame-src 'self' https://*.firebaseapp.com",
    )?;
    Ok(resp)
}

pub fn json_ok<T: serde::Serialize>(data: &T, origin: &str) -> Result<Response> {
    let resp = Response::from_json(data)?;
    apply_security_headers(resp, origin)
}

pub fn json_err(status: u16, msg: &str, origin: &str) -> Result<Response> {
    let body = serde_json::json!({ "ok": false, "error": msg });
    let resp = Response::from_json(&body)?.with_status(status);
    apply_security_headers(resp, origin)
}

pub fn generate_totp_secret() -> String {
    let mut bytes = [0u8; 20];
    let _ = getrandom::getrandom(&mut bytes);
    STANDARD.encode(bytes)
}

pub fn verify_totp_code(secret_b64: &str, code: &str) -> bool {
    let Ok(secret) = STANDARD.decode(secret_b64.trim()) else {
        return false;
    };
    let Ok(target_code) = code.trim().parse::<u32>() else {
        return false;
    };
    let step = (now_ms() / 1000) / 30;
    for offset in [-1i64, 0, 1] {
        let counter = (step + offset).to_be_bytes();
        let Ok(mut mac) = HmacSha1::new_from_slice(&secret) else {
            return false;
        };
        mac.update(&counter);
        let hash = mac.finalize().into_bytes();
        let idx = (hash[19] & 0x0f) as usize;
        let bin = ((hash[idx] as u32 & 0x7f) << 24)
            | ((hash[idx + 1] as u32) << 16)
            | ((hash[idx + 2] as u32) << 8)
            | (hash[idx + 3] as u32);
        if (bin % 1_000_000) == target_code {
            return true;
        }
    }
    false
}
