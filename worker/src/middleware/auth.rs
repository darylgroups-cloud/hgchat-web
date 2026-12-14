use crate::middleware::security::now_ms;
use crate::models::{AuthContext, DeviceRow, UserRow};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rsa::pkcs1v15::VerifyingKey;
use rsa::signature::Verifier;
use rsa::{BigUint, RsaPublicKey};
use serde::Deserialize;
use sha2::Sha256;
use wasm_bindgen::JsValue;
use worker::{Env, Fetch, Method, Request};

#[derive(Deserialize)]
struct JwtHeader {
    kid: String,
    alg: String,
}

#[derive(Deserialize)]
struct JwtClaims {
    sub: String,
    aud: String,
    iss: String,
    exp: i64,
    #[serde(default)]
    auth_time: i64,
    email: Option<String>,
    name: Option<String>,
    picture: Option<String>,
}

#[derive(Clone, Deserialize)]
struct JwkSet {
    keys: Vec<JwkKey>,
}

#[derive(Clone, Deserialize)]
struct JwkKey {
    kid: String,
    n: String,
    e: String,
}

thread_local! {
    static JWKS_CACHE: std::cell::RefCell<Option<(i64, JwkSet)>> = const { std::cell::RefCell::new(None) };
}

pub async fn verify_firebase_token(
    token: &str,
    project_id: &str,
) -> std::result::Result<(String, String, String, String), String> {
    let (uid, email, name, picture, _auth_time) =
        verify_firebase_token_with_auth_time(token, project_id).await?;
    Ok((uid, email, name, picture))
}

pub async fn verify_firebase_token_with_auth_time(
    token: &str,
    project_id: &str,
) -> std::result::Result<(String, String, String, String, i64), String> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        return Err("Token sai dinh dang JWT".into());
    }
    let header_bytes = URL_SAFE_NO_PAD
        .decode(parts[0])
        .map_err(|_| "Loi decode header")?;
    let header: JwtHeader =
        serde_json::from_slice(&header_bytes).map_err(|_| "Loi parse header")?;
    if header.alg != "RS256" {
        return Err("Thuat toan JWT khong hop le".into());
    }

    let now = now_ms();
    let cached_key = JWKS_CACHE.with(|cell| {
        cell.borrow().as_ref().and_then(|(ts, set)| {
            if now - *ts < 3_600_000 {
                set.keys.iter().find(|k| k.kid == header.kid).cloned()
            } else {
                None
            }
        })
    });

    let key = match cached_key {
        Some(k) => k,
        None => {
            let jwks_url = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
            let req = Request::new(jwks_url, Method::Get).map_err(|e| e.to_string())?;
            let mut resp = Fetch::Request(req)
                .send()
                .await
                .map_err(|e| e.to_string())?;
            let jwks: JwkSet = resp.json().await.map_err(|e| e.to_string())?;
            let found = jwks
                .keys
                .iter()
                .find(|k| k.kid == header.kid)
                .cloned()
                .ok_or("Khong tim thay khoa JWKS")?;
            JWKS_CACHE.with(|cell| *cell.borrow_mut() = Some((now, jwks)));
            found
        }
    };
    let n_bytes = URL_SAFE_NO_PAD
        .decode(&key.n)
        .map_err(|_| "Loi decode modulus")?;
    let e_bytes = URL_SAFE_NO_PAD
        .decode(&key.e)
        .map_err(|_| "Loi decode exponent")?;
    let pub_key = RsaPublicKey::new(
        BigUint::from_bytes_be(&n_bytes),
        BigUint::from_bytes_be(&e_bytes),
    )
    .map_err(|_| "Khoa RSA khong hop le")?;

    let signed_data = format!("{}.{}", parts[0], parts[1]);
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(parts[2])
        .map_err(|_| "Loi decode chu ky")?;
    let signature =
        rsa::pkcs1v15::Signature::try_from(sig_bytes.as_slice()).map_err(|_| "Chu ky RSA loi")?;
    let verifying_key = VerifyingKey::<Sha256>::new(pub_key);
    verifying_key
        .verify(signed_data.as_bytes(), &signature)
        .map_err(|_| "Xac thuc chu ky RS256 that bai")?;

    let claims_bytes = URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|_| "Loi decode payload")?;
    let claims: JwtClaims =
        serde_json::from_slice(&claims_bytes).map_err(|_| "Loi parse claims")?;
    let expected_iss = format!("https://securetoken.google.com/{}", project_id);
    if claims.aud != project_id || claims.iss != expected_iss {
        return Err("Token khong khop Project ID".into());
    }
    if claims.exp <= (now_ms() / 1000) {
        return Err("Phien dang nhap da het han".into());
    }
    Ok((
        claims.sub,
        claims.email.unwrap_or_default(),
        claims.name.unwrap_or_else(|| "Thanh vien Rustgram".into()),
        claims.picture.unwrap_or_default(),
        claims.auth_time,
    ))
}

pub async fn authenticate(req: &Request, env: &Env) -> std::result::Result<AuthContext, String> {
    let auth_header = req
        .headers()
        .get("Authorization")
        .ok()
        .flatten()
        .unwrap_or_default();
    let token = auth_header
        .strip_prefix("Bearer ")
        .ok_or("Thieu Authorization Bearer token")?;
    let project_id = env
        .var("FIREBASE_PROJECT_ID")
        .map(|v| v.to_string())
        .map_err(|_| "Thieu FIREBASE_PROJECT_ID")?;
    let (uid, email, name, picture, auth_time) =
        verify_firebase_token_with_auth_time(token, &project_id).await?;

    let db = env.d1("DB").map_err(|e| e.to_string())?;
    let now = now_ms();
    let existing = db
        .prepare("SELECT * FROM users WHERE id = ?1")
        .bind(&[JsValue::from_str(&uid)])
        .map_err(|e| e.to_string())?
        .first::<UserRow>(None)
        .await
        .map_err(|e| e.to_string())?;

    let user = match existing {
        Some(u) => {
            if u.is_disabled != 0 {
                return Err("Tai khoan da bi khoa boi quan tri vien".into());
            }
            u
        }
        None => {
            let short_id: String = uid.chars().take(6).collect::<String>().to_lowercase();
            let base_name: String = email
                .split('@')
                .next()
                .unwrap_or("user")
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(12)
                .collect::<String>()
                .to_lowercase();
            let username = format!(
                "@{}_{}",
                if base_name.is_empty() {
                    "rg"
                } else {
                    &base_name
                },
                short_id
            );
            db.prepare("INSERT INTO users (id, email, username, display_name, avatar_url, last_seen, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)")
                .bind(&[
                    JsValue::from_str(&uid),
                    JsValue::from_str(&email),
                    JsValue::from_str(&username),
                    JsValue::from_str(&name),
                    JsValue::from_str(&picture),
                    JsValue::from_f64(now as f64),
                ])
                .map_err(|e| e.to_string())?
                .run()
                .await
                .map_err(|e| e.to_string())?;

            db.prepare("INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?1, ?2)")
                .bind(&[JsValue::from_str(&uid), JsValue::from_f64(now as f64)])
                .map_err(|e| e.to_string())?
                .run()
                .await
                .map_err(|e| e.to_string())?;

            UserRow {
                id: uid.clone(),
                email,
                username,
                display_name: name,
                avatar_url: picture,
                bio: String::new(),
                last_seen: now,
                is_disabled: 0,
                two_fa_secret: String::new(),
                two_fa_enabled: 0,
                active_device_id: String::new(),
                created_at: now,
            }
        }
    };

    let device_id = req
        .headers()
        .get("X-Device-Id")
        .ok()
        .flatten()
        .unwrap_or_else(|| "web-default".into());
    let device_name = req
        .headers()
        .get("X-Device-Name")
        .ok()
        .flatten()
        .unwrap_or_else(|| "Trình duyệt Web".into());
    let cf_ip = req
        .headers()
        .get("CF-Connecting-IP")
        .ok()
        .flatten()
        .unwrap_or_default();
    let cf_city = req
        .headers()
        .get("CF-IPCity")
        .ok()
        .flatten()
        .unwrap_or_default();
    let cf_country = req
        .headers()
        .get("CF-IPCountry")
        .ok()
        .flatten()
        .unwrap_or_default();
    let loc_parts: Vec<String> = [cf_city, cf_country]
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let ip_info = match (loc_parts.is_empty(), cf_ip.trim().is_empty()) {
        (false, false) => format!("{} ({})", loc_parts.join(", "), cf_ip.trim()),
        (false, true) => loc_parts.join(", "),
        (true, false) => cf_ip.trim().to_string(),
        (true, true) => String::new(),
    };

    let dev_key = format!("{}_{}", user.id, device_id);
    let req_path = req.path();
    let is_claim_endpoint = req_path == "/api/session/claim";

    let dev_opt = db
        .prepare("SELECT * FROM devices WHERE id = ?1")
        .bind(&[JsValue::from_str(&dev_key)])
        .map_err(|e| e.to_string())?
        .first::<DeviceRow>(None)
        .await
        .map_err(|e| e.to_string())?;

    let requires_2fa = match dev_opt {
        Some(d) => {
            if d.is_revoked != 0 && req_path != "/api/session/logout" {
                let revoked_sec = d.last_active / 1000;
                if !is_claim_endpoint || auth_time <= revoked_sec {
                    return Err("SESSION_KICKED: Thiet bi nay da bi dang xuat tu xa".into());
                }
                let verified_flag = if user.two_fa_enabled != 0 { 0.0 } else { 1.0 };
                db.prepare("UPDATE devices SET is_revoked = 0, is_2fa_verified = ?1, device_name = ?2, last_active = ?3, ip_info = CASE WHEN ?4 != '' THEN ?4 ELSE COALESCE(ip_info, '') END WHERE id = ?5")
                    .bind(&[
                        JsValue::from_f64(verified_flag),
                        JsValue::from_str(&device_name),
                        JsValue::from_f64(now as f64),
                        JsValue::from_str(&ip_info),
                        JsValue::from_str(&dev_key),
                    ])
                    .map_err(|e| e.to_string())?
                    .run()
                    .await
                    .map_err(|e| e.to_string())?;
                user.two_fa_enabled != 0
            } else {
                if req_path != "/api/session/logout" {
                    let _ = db
                        .prepare("UPDATE devices SET last_active = ?1, ip_info = CASE WHEN ?2 != '' THEN ?2 ELSE COALESCE(ip_info, '') END, device_name = CASE WHEN ?3 != '' AND ?3 != 'Trình duyệt Web' THEN ?3 ELSE device_name END WHERE id = ?4")
                        .bind(&[
                            JsValue::from_f64(now as f64),
                            JsValue::from_str(&ip_info),
                            JsValue::from_str(&device_name),
                            JsValue::from_str(&dev_key),
                        ])
                        .map_err(|e| e.to_string())?
                        .run()
                        .await;
                }
                user.two_fa_enabled != 0 && d.is_2fa_verified == 0
            }
        }
        None => {
            let verified_flag = if user.two_fa_enabled != 0 { 0.0 } else { 1.0 };
            db.prepare("INSERT INTO devices (id, user_id, device_name, is_2fa_verified, is_revoked, last_active, created_at, ip_info) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5, ?6)")
                .bind(&[
                    JsValue::from_str(&dev_key),
                    JsValue::from_str(&user.id),
                    JsValue::from_str(&device_name),
                    JsValue::from_f64(verified_flag),
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(&ip_info),
                ])
                .map_err(|e| e.to_string())?
                .run()
                .await
                .map_err(|e| e.to_string())?;
            user.two_fa_enabled != 0
        }
    };

    if req_path == "/api/session/logout" {
        let _ = db
            .prepare(
                "UPDATE users SET active_device_id = '' WHERE id = ?1 AND active_device_id = ?2",
            )
            .bind(&[JsValue::from_str(&user.id), JsValue::from_str(&device_id)])
            .map_err(|e| e.to_string())?
            .run()
            .await;
        let _ = db
            .prepare("UPDATE devices SET is_revoked = 1, last_active = ?1 WHERE id = ?2")
            .bind(&[JsValue::from_f64(now as f64), JsValue::from_str(&dev_key)])
            .map_err(|e| e.to_string())?
            .run()
            .await;
        let fcm_tok = req
            .headers()
            .get("X-Fcm-Token")
            .ok()
            .flatten()
            .unwrap_or_default();
        if !fcm_tok.is_empty() {
            let ep = format!("fcm://{}", fcm_tok);
            let _ = db
                .prepare("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint = ?2")
                .bind(&[JsValue::from_str(&user.id), JsValue::from_str(&ep)])
                .map_err(|e| e.to_string())?
                .run()
                .await;
        }
    } else {
        let _ = db
            .prepare("UPDATE users SET last_seen = ?1 WHERE id = ?2")
            .bind(&[JsValue::from_f64(now as f64), JsValue::from_str(&user.id)])
            .map_err(|e| e.to_string())?
            .run()
            .await;
    }

    Ok(AuthContext {
        user,
        device_id: dev_key,
        raw_device_id: device_id,
        requires_2fa,
    })
}
