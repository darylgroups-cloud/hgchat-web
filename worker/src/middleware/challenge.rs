use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha1::Sha1;
use worker::{Request, Response, Result};

type HmacSha1 = Hmac<Sha1>;

#[derive(Deserialize)]
struct VerifyReq {
    token: String,
    nonce: String,
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

fn hmac_hex(secret: &str, msg: &str) -> String {
    let mut mac = HmacSha1::new_from_slice(secret.as_bytes()).expect("hmac");
    mac.update(msg.as_bytes());
    to_hex(&mac.finalize().into_bytes())
}

pub fn has_valid_clearance(req: &Request, ip: &str, ua: &str, secret: &str) -> bool {
    let cookie_hdr = req.headers().get("Cookie").ok().flatten().unwrap_or_default();
    let raw_val = cookie_hdr
        .split(';')
        .map(|s| s.trim())
        .find_map(|kv| kv.strip_prefix("__hg_clearance="))
        .unwrap_or("");
    let Some((exp_str, sig)) = raw_val.split_once('.') else {
        return false;
    };
    let Ok(exp_ms) = exp_str.parse::<u64>() else {
        return false;
    };
    if exp_ms <= worker::Date::now().as_millis() {
        return false;
    }
    let expected = hmac_hex(secret, &format!("ok:{}:{}:{}", exp_ms, ip, ua));
    sig == expected
}

pub fn serve_challenge_html(ip: &str, ua: &str, secret: &str) -> Result<Response> {
    let ts = worker::Date::now().as_millis();
    let sig = hmac_hex(secret, &format!("chal:{}:{}:{}", ts, ip, ua));
    let token = format!("{}.{}", ts, sig);
    let html = format!(
        r#"<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="hg-chal" content="{token}"><title>Xác minh bảo mật</title><style>body{{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#060B19;color:#e5e7eb;font-family:-apple-system,BlinkMacSystemFont,sans-serif}}.box{{text-align:center;padding:32px 28px;border:1px solid rgba(197,160,89,.35);border-radius:16px;background:rgba(10,16,32,.9);max-width:340px}}.spin{{width:38px;height:38px;margin:0 auto 18px;border:3px solid rgba(197,160,89,.2);border-top-color:#c5a059;border-radius:50%;animation:r .85s linear infinite}}@keyframes r{{to{{transform:rotate(360deg)}}}}h1{{font-size:16px;margin:0 0 8px;color:#c5a059;letter-spacing:.5px}}p{{font-size:13px;color:#9ca3af;margin:0}}</style></head><body><div class="box"><div class="spin"></div><h1>HG CHAT ZERO-TRUST</h1><p id="st">Đang kiểm tra bảo mật trình duyệt...</p></div><script src="/__hg_challenge.js" defer></script></body></html>"#
    );
    let mut resp = Response::from_html(html)?;
    let _ = resp.headers_mut().set("Cache-Control", "no-store, no-cache, must-revalidate");
    Ok(resp)
}

pub fn serve_challenge_js() -> Result<Response> {
    let js = r#"(async()=>{const st=document.getElementById("st");try{if(navigator.webdriver||!navigator.languages||navigator.languages.length===0){if(st)st.textContent="Trình duyệt tự động bị từ chối.";return;}const m=document.querySelector('meta[name="hg-chal"]');const token=m?m.getAttribute("content"):"";if(!token)return;const enc=new TextEncoder();const key=await crypto.subtle.importKey("raw",enc.encode("hg-pow"),{name:"HMAC",hash:"SHA-1"},false,["sign"]);let nonce=0;while(nonce<200000){const buf=await crypto.subtle.sign("HMAC",key,enc.encode(token+":"+nonce));const b=new Uint8Array(buf);if(b[0]===0&&(b[1]&0xf0)===0)break;nonce++;}const r=await fetch("/__hg_verify",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({token,nonce:String(nonce)})});if(r.ok){window.location.reload();}else if(st){st.textContent="Xác minh thất bại.";}}catch(e){if(st)st.textContent="Lỗi kết nối bảo mật.";}})();"#;
    let mut resp = Response::ok(js)?;
    let _ = resp.headers_mut().set("Content-Type", "application/javascript; charset=utf-8");
    let _ = resp.headers_mut().set("Cache-Control", "no-store");
    Ok(resp)
}

pub async fn handle_verify(mut req: Request, ip: &str, ua: &str, secret: &str) -> Result<Response> {
    let Ok(body) = req.json::<VerifyReq>().await else {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    };
    let Some((ts_str, sig)) = body.token.split_once('.') else {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    };
    let Ok(ts) = ts_str.parse::<u64>() else {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    };
    let now = worker::Date::now().as_millis();
    if now.saturating_sub(ts) > 120_000 {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    }
    if sig != hmac_hex(secret, &format!("chal:{}:{}:{}", ts, ip, ua)) {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    }
    let pow = hmac_hex("hg-pow", &format!("{}:{}", body.token, body.nonce));
    if !pow.starts_with("000") {
        return Ok(Response::error("ACCESS_DENIED", 403)?);
    }
    let exp = now + 43_200_000;
    let clear_sig = hmac_hex(secret, &format!("ok:{}:{}:{}", exp, ip, ua));
    let cookie = format!(
        "__hg_clearance={}.{}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200",
        exp, clear_sig
    );
    let mut resp = Response::from_json(&serde_json::json!({ "ok": true }))?;
    let _ = resp.headers_mut().set("Set-Cookie", &cookie);
    let _ = resp.headers_mut().set("Cache-Control", "no-store");
    Ok(resp)
}
