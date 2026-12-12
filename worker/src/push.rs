use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes128Gcm, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use getrandom::getrandom;
use hkdf::Hkdf;
use p256::{
    ecdh::diffie_hellman,
    ecdsa::{signature::Signer, Signature, SigningKey},
    EncodedPoint, PublicKey, SecretKey,
};
use sha2::Sha256;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use worker::{
    js_sys::{Array, Object, Reflect, Uint8Array},
    Date, Env, Fetch, Headers, Method, Request, RequestInit,
};

use crate::models::PushSubscriptionRow;

fn extract_origin(endpoint: &str) -> Result<String, String> {
    let scheme_idx = endpoint.find("://").ok_or("Invalid endpoint URL")?;
    let rest = &endpoint[scheme_idx + 3..];
    let slash_idx = rest.find('/').unwrap_or(rest.len());
    Ok(endpoint[..scheme_idx + 3 + slash_idx].to_string())
}

fn build_vapid_jwt(audience: &str, exp_secs: u64, vapid_priv_b64: &str) -> Result<String, String> {
    let header_b64 = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = serde_json::json!({
        "aud": audience,
        "exp": exp_secs,
        "sub": "mailto:admin@hgchat.app"
    })
    .to_string();
    let claims_b64 = URL_SAFE_NO_PAD.encode(claims.as_bytes());
    let signing_input = format!("{}.{}", header_b64, claims_b64);

    let priv_bytes = URL_SAFE_NO_PAD
        .decode(vapid_priv_b64.trim())
        .map_err(|e| format!("VAPID priv decode: {e}"))?;
    let signing_key =
        SigningKey::from_slice(&priv_bytes).map_err(|e| format!("VAPID key parse: {e}"))?;
    let sig: Signature = signing_key.sign(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());

    Ok(format!("{}.{}", signing_input, sig_b64))
}

fn encrypt_web_push_payload(
    p256dh_b64: &str,
    auth_b64: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    let ua_pub_bytes = URL_SAFE_NO_PAD
        .decode(p256dh_b64.trim())
        .map_err(|e| format!("p256dh decode: {e}"))?;
    let auth_bytes = URL_SAFE_NO_PAD
        .decode(auth_b64.trim())
        .map_err(|e| format!("auth decode: {e}"))?;

    let ua_public =
        PublicKey::from_sec1_bytes(&ua_pub_bytes).map_err(|e| format!("ua pubkey: {e}"))?;

    let mut salt = [0u8; 16];
    getrandom(&mut salt).map_err(|e| format!("salt rng: {e}"))?;

    let mut eph_bytes = [0u8; 32];
    getrandom(&mut eph_bytes).map_err(|e| format!("eph rng: {e}"))?;
    let as_secret = SecretKey::from_slice(&eph_bytes).map_err(|e| format!("as secret: {e}"))?;
    let as_public = as_secret.public_key();
    let as_pub_bytes = EncodedPoint::from(as_public).to_bytes();

    let shared = diffie_hellman(as_secret.to_nonzero_scalar(), ua_public.as_affine());
    let ecdh_secret = shared.raw_secret_bytes();

    let hk_auth = Hkdf::<Sha256>::new(Some(&auth_bytes), ecdh_secret.as_slice());
    let mut ikm = [0u8; 32];
    let mut key_info = Vec::with_capacity(14 + ua_pub_bytes.len() + as_pub_bytes.len());
    key_info.extend_from_slice(b"WebPush: info\x00");
    key_info.extend_from_slice(&ua_pub_bytes);
    key_info.extend_from_slice(&as_pub_bytes);
    hk_auth
        .expand(&key_info, &mut ikm)
        .map_err(|_| "HKDF ikm failed")?;

    let hk_salt = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0u8; 16];
    hk_salt
        .expand(b"Content-Encoding: aes128gcm\x00", &mut cek)
        .map_err(|_| "HKDF cek failed")?;

    let mut nonce_bytes = [0u8; 12];
    hk_salt
        .expand(b"Content-Encoding: nonce\x00", &mut nonce_bytes)
        .map_err(|_| "HKDF nonce failed")?;

    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|_| "AES init failed")?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut padded = Vec::with_capacity(plaintext.len() + 1);
    padded.extend_from_slice(plaintext);
    padded.push(0x02);
    let ciphertext = cipher
        .encrypt(nonce, padded.as_ref())
        .map_err(|_| "AES encrypt failed")?;

    let mut body = Vec::with_capacity(16 + 4 + 1 + as_pub_bytes.len() + ciphertext.len());
    body.extend_from_slice(&salt);
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(as_pub_bytes.len() as u8);
    body.extend_from_slice(&as_pub_bytes);
    body.extend_from_slice(&ciphertext);
    Ok(body)
}

fn pem_pkcs8_to_der(pem: &str) -> Result<Vec<u8>, String> {
    let b64: String = pem
        .lines()
        .filter(|l| !l.starts_with("-----") && !l.trim().is_empty())
        .map(|l| l.trim())
        .collect();
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("PEM decode: {e}"))
}
thread_local! { static FCM_TOK: std::cell::RefCell<Option<(String, String, u64)>> = const { std::cell::RefCell::new(None) }; }
async fn mint_fcm_access_token(sa_json: &str) -> Result<(String, String), String> {
    let now_chk = (Date::now().as_millis() / 1000) as u64;
    if let Some(hit) = FCM_TOK.with(|c| {
        c.borrow().as_ref().and_then(|(pid, tok, exp)| {
            if *exp > now_chk + 60 {
                Some((pid.clone(), tok.clone()))
            } else {
                None
            }
        })
    }) {
        return Ok(hit);
    }
    let sa: serde_json::Value =
        serde_json::from_str(sa_json).map_err(|e| format!("SA JSON: {e}"))?;
    let project_id = sa["project_id"]
        .as_str()
        .ok_or("No project_id")?
        .to_string();
    let client_email = sa["client_email"].as_str().ok_or("No client_email")?;
    let private_key_pem = sa["private_key"].as_str().ok_or("No private_key")?;
    let now = (Date::now().as_millis() / 1000) as u64;
    let h = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
    let c = URL_SAFE_NO_PAD.encode(serde_json::json!({"iss":client_email,"scope":"https://www.googleapis.com/auth/firebase.messaging","aud":"https://oauth2.googleapis.com/token","iat":now,"exp":now+3500}).to_string().as_bytes());
    let inp = format!("{}.{}", h, c);
    let der = pem_pkcs8_to_der(private_key_pem)?;
    let der_arr = Uint8Array::from(der.as_slice());
    let subtle: Object = Reflect::get(
        &Reflect::get(&js_sys::global(), &JsValue::from_str("crypto")).map_err(|_| "no crypto")?,
        &JsValue::from_str("subtle"),
    )
    .map_err(|_| "no subtle")?
    .dyn_into()
    .map_err(|_| "not obj")?;
    let alg = Object::new();
    let _ = Reflect::set(
        &alg,
        &JsValue::from_str("name"),
        &JsValue::from_str("RSASSA-PKCS1-v1_5"),
    );
    let _ = Reflect::set(
        &alg,
        &JsValue::from_str("hash"),
        &JsValue::from_str("SHA-256"),
    );
    let usages = Array::new();
    usages.push(&JsValue::from_str("sign"));
    let import_fn: js_sys::Function = Reflect::get(&subtle, &JsValue::from_str("importKey"))
        .map_err(|_| "no importKey")?
        .dyn_into()
        .map_err(|_| "not fn")?;
    let key = JsFuture::from(js_sys::Promise::from(
        import_fn
            .call5(
                &subtle,
                &JsValue::from_str("pkcs8"),
                &der_arr.buffer(),
                &alg,
                &JsValue::from_bool(false),
                &usages,
            )
            .map_err(|_| "call err")?,
    ))
    .await
    .map_err(|_| "await err")?;
    let sign_fn: js_sys::Function = Reflect::get(&subtle, &JsValue::from_str("sign"))
        .map_err(|_| "no sign")?
        .dyn_into()
        .map_err(|_| "not fn")?;
    let msg_arr = Uint8Array::from(inp.as_bytes());
    let sig_buf = JsFuture::from(js_sys::Promise::from(
        sign_fn
            .call3(
                &subtle,
                &JsValue::from_str("RSASSA-PKCS1-v1_5"),
                &key,
                &msg_arr.buffer(),
            )
            .map_err(|_| "sign err")?,
    ))
    .await
    .map_err(|_| "sign await err")?;
    let sig_u8 = Uint8Array::new(&sig_buf);
    let mut sig_vec = vec![0u8; sig_u8.length() as usize];
    sig_u8.copy_to(&mut sig_vec);
    let form = format!(
        "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion={}.{}",
        inp,
        URL_SAFE_NO_PAD.encode(&sig_vec)
    );
    let hdrs = Headers::new();
    let _ = hdrs.set("Content-Type", "application/x-www-form-urlencoded");
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(hdrs)
        .with_body(Some(JsValue::from_str(&form)));
    let mut resp = Fetch::Request(
        Request::new_with_init("https://oauth2.googleapis.com/token", &init)
            .map_err(|e| format!("{e}"))?,
    )
    .send()
    .await
    .map_err(|e| format!("{e}"))?;
    let tok: serde_json::Value = resp.json().await.map_err(|e| format!("{e}"))?;
    let at = tok["access_token"].as_str().ok_or("no token")?.to_string();
    FCM_TOK.with(|c| *c.borrow_mut() = Some((project_id.clone(), at.clone(), now + 3000)));
    Ok((project_id, at))
}
async fn send_fcm_v1(
    project_id: &str,
    token: &str,
    fcm_token: &str,
    payload: &serde_json::Value,
) -> Result<u16, String> {
    let kind = payload["kind"].as_str().unwrap_or("message");
    let call_id = payload["callId"]
        .as_str()
        .or_else(|| payload["call_id"].as_str())
        .unwrap_or("");
    let tag = payload["tag"].as_str().unwrap_or("");
    let chat_id = payload["chatId"].as_str().unwrap_or("");
    let ttl = if kind == "call" {
        "35s"
    } else if kind == "call_ended" {
        "60s"
    } else {
        "86400s"
    };
    let caller_name = payload["callerName"]
        .as_str()
        .unwrap_or_else(|| payload["title"].as_str().unwrap_or("HG CHAT"));
    let ts_str = payload["ts"]
        .as_i64()
        .map(|v| v.to_string())
        .unwrap_or_default();
    let mut android_cfg = serde_json::json!({
        "priority": "HIGH",
        "ttl": ttl,
        "direct_boot_ok": true
    });
    if kind == "call" || kind == "call_ended" {
        let key_suffix = if !call_id.is_empty() {
            call_id
        } else {
            chat_id
        };
        if !key_suffix.is_empty() {
            if let Some(obj) = android_cfg.as_object_mut() {
                obj.insert(
                    "collapse_key".to_string(),
                    serde_json::Value::String(format!("hgcall_{}", key_suffix)),
                );
            }
        }
    }
    let body = serde_json::json!({
        "message": {
            "token": fcm_token,
            "data": {
                "title": payload["title"].as_str().unwrap_or("HG CHAT"),
                "callerName": caller_name,
                "body": payload["body"].as_str().unwrap_or("Bạn có thông báo mới"),
                "kind": kind,
                "chatId": chat_id,
                "callId": call_id,
                "tag": tag,
                "ts": ts_str,
                "video": if payload["video"].as_bool().unwrap_or(false) { "1" } else { "0" }
            },
            "android": android_cfg
        }
    })
    .to_string();
    let hdrs = Headers::new();
    let _ = hdrs.set("Authorization", &format!("Bearer {}", token));
    let _ = hdrs.set("Content-Type", "application/json");
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(hdrs)
        .with_body(Some(JsValue::from_str(&body)));
    let url = format!(
        "https://fcm.googleapis.com/v1/projects/{}/messages:send",
        project_id
    );
    let mut resp = Fetch::Request(Request::new_with_init(&url, &init).map_err(|e| format!("{e}"))?)
        .send()
        .await
        .map_err(|e| format!("{e}"))?;
    let st = resp.status_code();
    if !(200..300).contains(&st) {
        worker::console_error!(
            "[FCM v1] status={} kind={} err={}",
            st,
            kind,
            resp.text().await.unwrap_or_default()
        );
    }
    Ok(st)
}

pub async fn send_push_to_user(
    env: &Env,
    target_user_id: &str,
    payload: &serde_json::Value,
) -> worker::Result<usize> {
    let vapid_pair = match (
        env.secret("VAPID_PUBLIC_KEY"),
        env.secret("VAPID_PRIVATE_KEY"),
    ) {
        (Ok(a), Ok(b)) => Some((a.to_string(), b.to_string())),
        _ => None,
    };

    let db = env.d1("DB")?;
    let subs = db
        .prepare(
            "SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?1",
        )
        .bind(&[JsValue::from_str(target_user_id)])?
        .all()
        .await?
        .results::<PushSubscriptionRow>()?;

    if subs.is_empty() {
        return Ok(0);
    }
    let mut fcm_auth = None;
    if subs.iter().any(|s| s.endpoint.starts_with("fcm://")) {
        if let Ok(sa) = env.secret("FIREBASE_SERVICE_ACCOUNT") {
            fcm_auth = mint_fcm_access_token(&sa.to_string()).await.ok();
        }
    }

    let is_call = matches!(
        payload.get("kind").and_then(|v| v.as_str()),
        Some("call" | "call_ended")
    );
    let ttl_str = if is_call { "45" } else { "86400" };
    let payload_str = payload.to_string();
    let now_secs = (Date::now().as_millis() / 1000) as u64;
    let mut delivered = 0usize;

    for sub in subs {
        if let Some(fcm_tok) = sub.endpoint.strip_prefix("fcm://") {
            if let Some((ref pid, ref atok)) = fcm_auth {
                if let Ok(st) = send_fcm_v1(pid, atok, fcm_tok, payload).await {
                    if (200..300).contains(&st) {
                        delivered += 1;
                    } else if st == 404 || st == 410 {
                        let _ = db
                            .prepare("DELETE FROM push_subscriptions WHERE id = ?1")
                            .bind(&[JsValue::from_str(&sub.id)])?
                            .run()
                            .await;
                    }
                }
            }
            continue;
        }
        let Some((ref vapid_pub_str, ref vapid_priv_str)) = vapid_pair else {
            continue;
        };
        let Ok(audience) = extract_origin(&sub.endpoint) else {
            continue;
        };
        let Ok(jwt) = build_vapid_jwt(&audience, now_secs + 43_200, &vapid_priv_str) else {
            continue;
        };
        let Ok(encrypted_body) =
            encrypt_web_push_payload(&sub.p256dh, &sub.auth, payload_str.as_bytes())
        else {
            continue;
        };

        let clean_vapid_pub = vapid_pub_str.trim().trim_end_matches('=');
        let headers = Headers::new();
        let _ = headers.set(
            "Authorization",
            &format!("vapid t={}, k={}", jwt, clean_vapid_pub),
        );
        let _ = headers.set("Content-Encoding", "aes128gcm");
        let _ = headers.set("Content-Type", "application/octet-stream");
        let _ = headers.set("TTL", ttl_str);
        let _ = headers.set("Urgency", "high");
        if is_call {
            let _ = headers.set("Topic", "hgcall");
        }

        let uint8 = Uint8Array::from(encrypted_body.as_slice());
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(headers)
            .with_body(Some(uint8.into()));

        if let Ok(req) = Request::new_with_init(&sub.endpoint, &init) {
            if let Ok(mut resp) = Fetch::Request(req).send().await {
                let status = resp.status_code();
                if (200..300).contains(&status) {
                    delivered += 1;
                } else {
                    let err_txt = resp.text().await.unwrap_or_default();
                    worker::console_error!(
                        "[WebPush] status={} audience={} err={}",
                        status,
                        audience,
                        err_txt
                    );
                    if status == 404 || status == 410 {
                        let _ = db
                            .prepare("DELETE FROM push_subscriptions WHERE id = ?1")
                            .bind(&[JsValue::from_str(&sub.id)])?
                            .run()
                            .await;
                    }
                }
            }
        }
    }

    Ok(delivered)
}

const E2EE_PREVIEW_PREFIXES: &[&str] = &[
    "hg_e2ee:v1:",
    "hg_e2ee:v2:",
    "hg_e2ee:v3:",
    "e2ee:v1:",
    "hg_e2ee_file:v1:",
    "hg_e2ee_file:v2:",
];

pub fn format_message_preview(msg_type: &str, content: &str) -> String {
    match msg_type {
        "image" => "Đã gửi một hình ảnh".to_string(),
        "video" => "Đã gửi một video".to_string(),
        "audio" => "Đã gửi tin nhắn thoại".to_string(),
        "location" => "Đã chia sẻ vị trí GPS".to_string(),
        "file" => "Đã gửi một tệp đính kèm".to_string(),
        _ if E2EE_PREVIEW_PREFIXES.iter().any(|p| content.starts_with(p)) => {
            "Tin nhắn được mã hóa đầu cuối".to_string()
        }
        _ => content.chars().take(90).collect(),
    }
}

pub fn build_message_push_payload(
    chat_id: &str,
    chat_type: &str,
    chat_title: &str,
    sender_name: &str,
    msg_type: &str,
    content: &str,
) -> serde_json::Value {
    let preview = format_message_preview(msg_type, content);
    let (push_title, push_body) = if chat_type == "direct" {
        (format!("HG CHAT - {}", sender_name), preview)
    } else {
        (
            format!("HG CHAT - {}", chat_title),
            format!("{}: {}", sender_name, preview),
        )
    };
    serde_json::json!({
        "title": push_title,
        "body": push_body,
        "chatId": chat_id,
        "tag": format!("hgchat-{}", chat_id),
        "kind": "message",
        "badgeCount": 1
    })
}
