use base64::{engine::general_purpose::STANDARD, Engine as _};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha1::Sha1;
use std::cell::RefCell;
use std::collections::HashMap;
use wasm_bindgen::JsValue;
use worker::{D1Database, Env, Headers, Request, Response, Result};

type HmacSha1 = Hmac<Sha1>;

thread_local! {
    static RATE_BUCKETS: RefCell<HashMap<String, (i64, u32)>> = RefCell::new(HashMap::new());
    static HONEYPOT_BANS: RefCell<HashMap<String, u64>> = RefCell::new(HashMap::new());
    static CLEAN_IP_CACHE: RefCell<HashMap<String, i64>> = RefCell::new(HashMap::new());
}

pub fn now_ms() -> i64 {
    js_sys::Date::now() as i64
}

pub fn check_rate_limit(key: &str, max_hits: u32, window_ms: i64) -> bool {
    let now = now_ms();
    RATE_BUCKETS.with(|cell| {
        let mut map = cell.borrow_mut();
        if map.len() > 4096 {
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
    let req_origin = req
        .headers()
        .get("Origin")
        .ok()
        .flatten()
        .unwrap_or_default();
    if req_origin == allowed
        || req_origin == "https://localhost"
        || req_origin.starts_with("http://localhost:")
    {
        req_origin
    } else {
        allowed
    }
}

pub fn apply_security_headers(mut resp: Response, origin: &str) -> Result<Response> {
    let h: &mut Headers = resp.headers_mut();
    h.set("Access-Control-Allow-Origin", origin)?;
    h.set(
        "Access-Control-Allow-Methods",
        "GET, POST, PUT, DELETE, OPTIONS",
    )?;
    h.set(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Device-Id, X-Device-Name, X-Fcm-Token",
    )?;
    h.set("Access-Control-Max-Age", "86400")?;
    h.set("X-Frame-Options", "DENY")?;
    h.set("X-Content-Type-Options", "nosniff")?;
    h.set("Referrer-Policy", "strict-origin-when-cross-origin")?;
    h.set(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains; preload",
    )?;
    h.set(
        "Permissions-Policy",
        "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()",
    )?;
    h.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups")?;
    h.set("Cross-Origin-Resource-Policy", "same-origin")?;
    h.set(
        "X-Robots-Tag",
        "noindex, nofollow, noarchive, nosnippet, noimageindex",
    )?;
    h.set("X-Permitted-Cross-Domain-Policies", "none")?;
    h.set(
        "Content-Security-Policy",
        "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://*.r2.cloudflarestorage.com wss://*.workers.dev https://*.workers.dev https://api.bigdatacloud.net stun: turn: turns:; img-src 'self' data: blob: https: https://*.r2.cloudflarestorage.com; media-src 'self' blob: https://*.r2.cloudflarestorage.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval' https://apis.google.com; frame-src 'self' https://*.firebaseapp.com",
    )?;
    Ok(resp)
}

pub fn json_ok<T: serde::Serialize>(data: &T, origin: &str) -> Result<Response> {
    let mut resp = Response::from_json(data)?;
    let _ = resp
        .headers_mut()
        .set("Cache-Control", "no-store, no-cache, must-revalidate");
    let _ = resp.headers_mut().set("Pragma", "no-cache");
    apply_security_headers(resp, origin)
}

pub fn json_err(status: u16, msg: &str, origin: &str) -> Result<Response> {
    let body = serde_json::json!({ "ok": false, "error": msg });
    let mut resp = Response::from_json(&body)?.with_status(status);
    let _ = resp
        .headers_mut()
        .set("Cache-Control", "no-store, no-cache, must-revalidate");
    let _ = resp.headers_mut().set("Pragma", "no-cache");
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

pub fn is_blocked_bot_or_scanner(req: &Request) -> Option<&'static str> {
    let path_low = req.path().to_ascii_lowercase();
    const PROBE_PATHS: &[&str] = &[
        "/.env",
        "/.dev.vars",
        "/wrangler.toml",
        "/.git",
        "/wp-admin",
        "/wp-login",
        "/phpmyadmin",
        "/.aws",
        "/actuator",
        "/server-status",
        "/.ds_store",
        "/cgi-bin",
        "/xmlrpc.php",
    ];
    if PROBE_PATHS
        .iter()
        .any(|p| path_low == *p || path_low.starts_with(&format!("{}/", p)))
    {
        return Some("ACCESS_DENIED");
    }
    let ua = req
        .headers()
        .get("User-Agent")
        .ok()
        .flatten()
        .unwrap_or_default();
    let ua_trim = ua.trim();
    if ua_trim.len() < 12 {
        return Some("ACCESS_DENIED");
    }
    let ua_low = ua_trim.to_ascii_lowercase();
    const BOT_SIGS: &[&str] = &[
        "curl/",
        "wget/",
        "python-requests",
        "python-urllib",
        "aiohttp",
        "httpx",
        "go-http-client",
        "scrapy",
        "headlesschrome",
        "puppeteer",
        "playwright",
        "selenium",
        "phantomjs",
        "sqlmap",
        "nikto",
        "nmap",
        "masscan",
        "zgrab",
        "gobuster",
        "dirbuster",
        "wfuzz",
        "ffuf",
        "nuclei",
        "acunetix",
        "nessus",
        "burpsuite",
        "gptbot",
        "chatgpt-user",
        "ccbot",
        "bytespider",
        "claudebot",
        "anthropic-ai",
        "google-extended",
        "ahrefsbot",
        "semrushbot",
        "mj12bot",
        "dotbot",
        "petalbot",
        "yandexbot",
        "baiduspider",
        "bingbot",
        "googlebot",
        "applebot",
        "facebookexternalhit",
        "twitterbot",
        "linkedinbot",
        "slackbot",
        "discordbot",
        "telegrambot",
        "whatsapp",
        "bot/",
        "spider/",
        "crawler",
    ];
    if BOT_SIGS.iter().any(|sig| ua_low.contains(sig)) {
        return Some("ACCESS_DENIED");
    }
    let is_known_client = ua_low.contains("mozilla/5.0")
        || ua_low.contains("applewebkit/")
        || ua_low.contains("hgchat")
        || ua_low.contains("okhttp/")
        || ua_low.contains("dalvik/");
    if !is_known_client {
        return Some("ACCESS_DENIED");
    }
    let m = req.method();
    if matches!(
        m,
        worker::Method::Post | worker::Method::Put | worker::Method::Delete | worker::Method::Patch
    ) {
        let fetch_site = req
            .headers()
            .get("Sec-Fetch-Site")
            .ok()
            .flatten()
            .unwrap_or_default();
        if fetch_site.eq_ignore_ascii_case("cross-site") {
            return Some("ACCESS_DENIED");
        }
    }
    None
}

fn has_invisible_or_bidi_unicode(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(
            c,
            '\u{200B}'..='\u{200D}'
                | '\u{2060}'
                | '\u{FEFF}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
        )
    })
}

pub fn validate_upload_security(
    file_name: &str,
    mime_type: &str,
) -> std::result::Result<(), String> {
    let clean = file_name.trim();
    if clean.is_empty() || clean.len() > 180 {
        return Err("Ten tep khong hop le hoac vuot qua 180 ky tu".to_string());
    }
    if clean.contains("..") || clean.contains('/') || clean.contains('\\') || clean.contains('\0') {
        return Err("Ten tep chua ky tu dieu huong bi cam".to_string());
    }
    if has_invisible_or_bidi_unicode(clean) {
        return Err("Ten tep chua ky tu Unicode an hoac dao chieu bi cam".to_string());
    }
    let parts: Vec<String> = clean.split('.').map(|s| s.to_ascii_lowercase()).collect();
    if parts.len() < 2 {
        return Err("Tep bat buoc phai co phan mo rong hop le".to_string());
    }
    const DANGEROUS_EXTS: &[&str] = &[
        "exe", "msi", "bat", "cmd", "scr", "pif", "vbs", "vbe", "js", "jse", "wsf", "wsh", "ps1",
        "psm1", "apk", "ipa", "deb", "rpm", "dmg", "pkg", "sh", "bash", "bin", "elf", "dll", "sys",
        "drv", "iso", "img", "vhd", "vhdx", "lnk", "hta", "chm", "reg", "jar", "html", "htm",
        "xhtml", "svg", "xml", "php", "jsp", "asp", "aspx", "cgi", "pl", "py", "rb",
    ];
    if parts.len() > 2 {
        for mid in &parts[1..parts.len() - 1] {
            if DANGEROUS_EXTS.contains(&mid.as_str()) {
                return Err("Phat hien tep gia mao phan mo rong kep nguy hiem".to_string());
            }
        }
    }
    let ext = parts.last().unwrap().as_str();
    let allowed_mimes: &[&str] = match ext {
        "enc" => &["application/octet-stream"],
        "jpg" | "jpeg" => &["image/jpeg"],
        "png" => &["image/png"],
        "webp" => &["image/webp"],
        "gif" => &["image/gif"],
        "heic" | "heif" => &["image/heic", "image/heif"],
        "avif" => &["image/avif"],
        "mp3" => &["audio/mpeg", "audio/mp3"],
        "m4a" => &["audio/mp4", "audio/x-m4a"],
        "aac" => &["audio/aac"],
        "ogg" => &["audio/ogg", "video/ogg"],
        "opus" => &["audio/opus", "audio/ogg"],
        "wav" => &["audio/wav", "audio/x-wav"],
        "flac" => &["audio/flac"],
        "webm" => &["video/webm", "audio/webm"],
        "mp4" => &["video/mp4"],
        "mov" => &["video/quicktime"],
        "mkv" => &["video/x-matroska"],
        "m4v" => &["video/x-m4v", "video/mp4"],
        "pdf" => &["application/pdf"],
        "txt" => &["text/plain"],
        "csv" => &["text/csv", "text/plain"],
        "doc" => &["application/msword"],
        "docx" => &["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        "xls" => &["application/vnd.ms-excel"],
        "xlsx" => &["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
        "ppt" => &["application/vnd.ms-powerpoint"],
        "pptx" => &["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
        "zip" => &["application/zip", "application/x-zip-compressed"],
        "rar" => &["application/vnd.rar", "application/x-rar-compressed"],
        "7z" => &["application/x-7z-compressed"],
        _ => {
            return Err(format!(
                "Dinh dang .{} bi chan theo chinh sach bao mat",
                ext
            ))
        }
    };
    let norm_mime = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !norm_mime.is_empty()
        && norm_mime != "application/octet-stream"
        && !allowed_mimes.contains(&norm_mime.as_str())
    {
        return Err(format!(
            "Loai noi dung ({}) khong khop voi duoi tep .{}",
            norm_mime, ext
        ));
    }
    Ok(())
}

pub fn validate_message_security(content: &str) -> std::result::Result<(), String> {
    if content.is_empty() {
        return Ok(());
    }
    if has_invisible_or_bidi_unicode(content) {
        return Err("Tin nhan chua ky tu Unicode an hoac dao chieu bi chan".to_string());
    }
    let low = content.to_ascii_lowercase();
    const BAD_SCHEMES: &[&str] = &[
        "javascript:",
        "data:text/html",
        "data:application/",
        "data:image/svg",
        "vbscript:",
        "file://",
        "intent://",
        "ms-appx:",
        "filesystem:",
    ];
    if BAD_SCHEMES.iter().any(|s| low.contains(s)) {
        return Err("Lien ket chua giao thuc nguy hiem bi chan".to_string());
    }
    const EXEC_URL_EXTS: &[&str] = &[
        ".exe", ".msi", ".bat", ".cmd", ".scr", ".pif", ".vbs", ".vbe", ".js", ".jse", ".wsf",
        ".wsh", ".ps1", ".psm1", ".apk", ".ipa", ".deb", ".rpm", ".dmg", ".pkg", ".sh", ".bash",
        ".bin", ".elf", ".dll", ".sys", ".drv", ".iso", ".img", ".vhd", ".vhdx", ".lnk", ".hta",
        ".chm", ".reg", ".jar",
    ];
    for raw_tok in content.split_whitespace() {
        let tok = raw_tok.trim_matches(
            &[
                '"', '\'', '(', ')', '[', ']', '{', '}', '<', '>', '.', ',', ';', '!', '?',
            ][..],
        );
        let tok_low = tok.to_ascii_lowercase();
        let after_scheme = tok_low
            .strip_prefix("https://")
            .or_else(|| tok_low.strip_prefix("http://"))
            .or_else(|| {
                if tok_low.starts_with("www.") {
                    Some(tok_low.as_str())
                } else {
                    None
                }
            });
        if let Some(rest) = after_scheme {
            let authority = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
            if authority.contains('@') {
                return Err("Chan lien ket chua ky tu '@' gia mao ten mien".to_string());
            }
            let host = authority.split(':').next().unwrap_or("");
            if host.contains("xn--") {
                return Err(
                    "Chan ten mien quoc te hoa Punycode (xn--) co nguy co gia mao".to_string(),
                );
            }
            if host.starts_with('[') && host.ends_with(']') {
                return Err("Chan lien ket tro truc tiep toi dia chi IPv6".to_string());
            }
            let octets: Vec<&str> = host.split('.').collect();
            if octets.len() == 4
                && octets
                    .iter()
                    .all(|o| !o.is_empty() && o.chars().all(|c| c.is_ascii_digit()))
            {
                return Err("Chan lien ket tro truc tiep toi dia chi IP tran".to_string());
            }
            let path_only = rest.split(&['?', '#'][..]).next().unwrap_or("");
            if EXEC_URL_EXTS.iter().any(|ext| path_only.ends_with(ext)) {
                return Err(
                    "Chan lien ket tai truc tiep tep thuc thi/cai dat nguy hiem".to_string()
                );
            }
        }
    }
    Ok(())
}

pub fn is_honeypot_trap_path(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    const TRAPS: &[&str] = &[
        "/.env",
        "/.git/",
        "/.aws/",
        "/.ssh/",
        "/wp-admin",
        "/wp-login.php",
        "/phpmyadmin",
        "/actuator",
        "/phpinfo.php",
        "/server-status",
        "/.ds_store",
    ];
    TRAPS.iter().any(|t| p == *t || p.starts_with(t))
}

pub fn ban_ip_honeypot(ip: &str) {
    let until = worker::Date::now().as_millis() + 900_000;
    HONEYPOT_BANS.with(|m| {
        let mut map = m.borrow_mut();
        if map.len() > 2048 {
            let now = worker::Date::now().as_millis();
            map.retain(|_, exp| *exp > now);
        }
        map.insert(ip.to_string(), until);
    });
}

pub fn is_ip_honeypot_banned(ip: &str) -> bool {
    let now = worker::Date::now().as_millis();
    HONEYPOT_BANS.with(|m| m.borrow().get(ip).copied().unwrap_or(0) > now)
}

pub async fn check_global_rate_limit(
    db: &D1Database,
    key: &str,
    max_hits: u32,
    window_ms: i64,
) -> bool {
    if !check_rate_limit(key, max_hits, window_ms) {
        return false;
    }
    let now = now_ms();
    let expires_at = now + window_ms;
    let stmt = match db
        .prepare(
            "INSERT INTO security_rate_limits (rate_key, window_start, hits, expires_at)              VALUES (?1, ?2, 1, ?3)              ON CONFLICT(rate_key) DO UPDATE SET                window_start = CASE WHEN (?2 - security_rate_limits.window_start) >= ?4 THEN ?2 ELSE security_rate_limits.window_start END,                hits = CASE WHEN (?2 - security_rate_limits.window_start) >= ?4 THEN 1 ELSE security_rate_limits.hits + 1 END,                expires_at = CASE WHEN (?2 - security_rate_limits.window_start) >= ?4 THEN ?3 ELSE security_rate_limits.expires_at END              RETURNING hits",
        )
        .bind(&[
            JsValue::from_str(key),
            JsValue::from_f64(now as f64),
            JsValue::from_f64(expires_at as f64),
            JsValue::from_f64(window_ms as f64),
        ]) {
        Ok(s) => s,
        Err(_) => return true,
    };
    match stmt.first::<Value>(None).await {
        Ok(Some(row)) => {
            let hits = row.get("hits").and_then(|v| v.as_i64()).unwrap_or(1);
            hits <= max_hits as i64
        }
        _ => true,
    }
}

pub async fn ban_ip_global(db: &D1Database, ip: &str, reason: &str, duration_ms: i64) {
    let clean_ip = ip.trim();
    if clean_ip.is_empty() || clean_ip == "unknown" {
        return;
    }
    let now = now_ms();
    let until = now + duration_ms.max(60_000);
    HONEYPOT_BANS.with(|m| {
        let mut map = m.borrow_mut();
        if map.len() > 2048 {
            let now_u64 = now.max(0) as u64;
            map.retain(|_, exp| *exp > now_u64);
        }
        map.insert(clean_ip.to_string(), until.max(0) as u64);
    });
    CLEAN_IP_CACHE.with(|m| {
        m.borrow_mut().remove(clean_ip);
    });
    if let Ok(stmt) = db
        .prepare(
            "INSERT INTO security_ip_bans (ip, reason, banned_until, updated_at)              VALUES (?1, ?2, ?3, ?4)              ON CONFLICT(ip) DO UPDATE SET                reason = excluded.reason,                banned_until = MAX(security_ip_bans.banned_until, excluded.banned_until),                updated_at = excluded.updated_at",
        )
        .bind(&[
            JsValue::from_str(clean_ip),
            JsValue::from_str(reason),
            JsValue::from_f64(until as f64),
            JsValue::from_f64(now as f64),
        ])
    {
        let _ = stmt.run().await;
    }
}

pub async fn is_ip_globally_banned(db: &D1Database, ip: &str) -> bool {
    let clean_ip = ip.trim();
    if clean_ip.is_empty() || clean_ip == "unknown" {
        return false;
    }
    if is_ip_honeypot_banned(clean_ip) {
        return true;
    }
    let now = now_ms();
    let cached_clean =
        CLEAN_IP_CACHE.with(|m| m.borrow().get(clean_ip).copied().unwrap_or(0) > now);
    if cached_clean {
        return false;
    }
    let stmt = match db
        .prepare("SELECT banned_until FROM security_ip_bans WHERE ip = ?1 AND banned_until > ?2")
        .bind(&[JsValue::from_str(clean_ip), JsValue::from_f64(now as f64)])
    {
        Ok(s) => s,
        Err(_) => return false,
    };
    if let Ok(Some(row)) = stmt.first::<Value>(None).await {
        let until = row
            .get("banned_until")
            .and_then(|v| v.as_i64())
            .unwrap_or(now + 60_000);
        HONEYPOT_BANS.with(|m| {
            m.borrow_mut()
                .insert(clean_ip.to_string(), until.max(0) as u64);
        });
        return true;
    }
    CLEAN_IP_CACHE.with(|m| {
        let mut map = m.borrow_mut();
        if map.len() > 4096 {
            map.retain(|_, exp| *exp > now);
        }
        map.insert(clean_ip.to_string(), now + 15_000);
    });
    false
}

pub async fn cleanup_expired_security_records(db: &D1Database) {
    let now = now_ms();
    if let Ok(stmt) = db
        .prepare("DELETE FROM security_rate_limits WHERE expires_at <= ?1")
        .bind(&[JsValue::from_f64(now as f64)])
    {
        let _ = stmt.run().await;
    }
    if let Ok(stmt) = db
        .prepare("DELETE FROM security_ip_bans WHERE banned_until <= ?1")
        .bind(&[JsValue::from_f64(now as f64)])
    {
        let _ = stmt.run().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn honeypot_trap_detection_blocks_scanner_paths() {
        assert!(is_honeypot_trap_path("/.env"));
        assert!(is_honeypot_trap_path("/wp-login.php"));
        assert!(is_honeypot_trap_path("/phpinfo.php"));
        assert!(!is_honeypot_trap_path("/api/chats"));
        assert!(!is_honeypot_trap_path("/ws/inbox"));
    }
}
