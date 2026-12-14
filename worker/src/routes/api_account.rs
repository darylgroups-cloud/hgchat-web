#![allow(unused_imports, dead_code)]
use super::api::*;
use crate::middleware::security::{
    check_global_rate_limit, check_rate_limit, generate_totp_secret, json_err, json_ok, now_ms,
    validate_message_security, validate_upload_security, verify_totp_code,
};
use crate::models::{
    AcceptContactBody, AuthContext, ChatMemberInfo, ChatRow, ContactRow, MessageRow,
    PushSubscribeBody, RingCallBody, SaveContactBody, UserRow, UserSettingsRow,
};
use crate::services::r2_signer::{
    build_r2_presigned_url, presign_r2_multipart_abort, presign_r2_multipart_complete,
    presign_r2_multipart_init, presign_r2_multipart_part,
};
use serde::Deserialize;
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

pub(super) async fn handle(
    mut req: Request,
    env: &Env,
    ctx: &AuthContext,
    origin: &str,
) -> Result<Response> {
    let path = req.path();
    let method = req.method();
    let db = env.d1("DB")?;
    let now = now_ms();

    if method == Method::Get && path == "/api/e2ee/keys/me" {
        let row = db
            .prepare("SELECT user_id, device_id, device_name, public_key, key_version, updated_at FROM e2ee_identity_keys WHERE user_id = ?1 AND device_id = ?2")
            .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&ctx.raw_device_id)])?
            .first::<Value>(None)
            .await?;
        let device_keys = db
            .prepare("SELECT ik.user_id, ik.device_id, ik.device_name, ik.public_key, ik.key_version, ik.updated_at FROM e2ee_identity_keys ik INNER JOIN devices d ON d.id = (ik.user_id || '_' || ik.device_id) WHERE ik.user_id = ?1 AND d.is_revoked = 0")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<Value>()?;
        return json_ok(
            &serde_json::json!({ "ok": true, "bundle": row, "device_keys": device_keys }),
            origin,
        );
    }

    if method == Method::Put && path == "/api/e2ee/keys/me" {
        let Ok(body) = req.json::<UpsertIdentityKeyBody>().await else {
            return json_err(400, "Du lieu khoa E2EE khong hop le", origin);
        };
        let pub_key = body.public_key.trim();
        let target_dev = body
            .device_id
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&ctx.raw_device_id);
        let dev_name = body
            .device_name
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("Thiết bị HG CHAT");
        let ver = body.key_version.unwrap_or(1).max(1);
        if pub_key.is_empty() || pub_key.len() > 2048 || target_dev.len() > 128 {
            return json_err(400, "Kich thuoc khoa E2EE khong hop le", origin);
        }
        db.prepare("INSERT INTO e2ee_identity_keys (user_id, device_id, device_name, public_key, key_version, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(user_id, device_id) DO UPDATE SET device_name = CASE WHEN excluded.device_name != '' THEN excluded.device_name ELSE e2ee_identity_keys.device_name END, public_key = excluded.public_key, key_version = excluded.key_version, updated_at = excluded.updated_at")
            .bind(&[
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(target_dev),
                JsValue::from_str(dev_name),
                JsValue::from_str(pub_key),
                JsValue::from_f64(ver as f64),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;
        return json_ok(
            &serde_json::json!({ "ok": true, "device_id": target_dev }),
            origin,
        );
    }

    if method == Method::Get && path == "/api/e2ee/backup" {
        if !check_global_rate_limit(&db, &format!("vault_r:{}", ctx.user.id), 30, 300_000).await {
            return json_err(
                429,
                "Truy cap ban sao luu qua nhanh, vui long cho giay lat",
                origin,
            );
        }
        let row = db
            .prepare("SELECT user_id, encrypted_vault, key_salt, kdf, vault_version, room_count, updated_at FROM e2ee_key_backups WHERE user_id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?;
        return json_ok(
            &serde_json::json!({ "ok": true, "has_backup": row.is_some(), "backup": row }),
            origin,
        );
    }

    if method == Method::Put && path == "/api/e2ee/backup" {
        if !check_global_rate_limit(&db, &format!("vault_w:{}", ctx.user.id), 15, 300_000).await {
            return json_err(
                429,
                "Sao luu khoa qua nhanh, vui long thu lai sau it phut",
                origin,
            );
        }
        let Ok(body) = req.json::<UpsertKeyBackupBody>().await else {
            return json_err(400, "Du lieu sao luu khoa E2EE khong hop le", origin);
        };
        let encrypted_vault = body.encrypted_vault.trim();
        let key_salt = body.key_salt.trim();
        let kdf = body
            .kdf
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("pbkdf2-sha256-600000");
        let vault_ver = body.vault_version.unwrap_or(3).max(1);
        let room_count = body.room_count.unwrap_or(0).max(0);
        if encrypted_vault.is_empty()
            || encrypted_vault.len() > 200_000
            || key_salt.is_empty()
            || key_salt.len() > 256
            || kdf.len() > 64
        {
            return json_err(400, "Kich thuoc goi sao luu E2EE khong hop le", origin);
        }
        db.prepare("INSERT INTO e2ee_key_backups (user_id, encrypted_vault, key_salt, kdf, vault_version, room_count, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(user_id) DO UPDATE SET encrypted_vault = excluded.encrypted_vault, key_salt = excluded.key_salt, kdf = excluded.kdf, vault_version = excluded.vault_version, room_count = excluded.room_count, updated_at = excluded.updated_at")
            .bind(&[
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(encrypted_vault),
                JsValue::from_str(key_salt),
                JsValue::from_str(kdf),
                JsValue::from_f64(vault_ver as f64),
                JsValue::from_f64(room_count as f64),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;
        return json_ok(
            &serde_json::json!({
                "ok": true,
                "vault_version": vault_ver,
                "room_count": room_count,
                "updated_at": now
            }),
            origin,
        );
    }

    if method == Method::Delete && path == "/api/e2ee/backup" {
        db.prepare("DELETE FROM e2ee_key_backups WHERE user_id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/e2ee/keys/batch" {
        let Ok(body) = req.json::<BatchPublicKeysBody>().await else {
            return json_err(400, "Danh sach user_ids khong hop le", origin);
        };
        let mut keys: Vec<Value> = Vec::new();
        for raw_uid in body.user_ids.iter().take(100) {
            let uid = raw_uid.trim();
            if uid.is_empty() {
                continue;
            }
            let dev_rows = db
                .prepare("SELECT ik.user_id, ik.device_id, ik.device_name, ik.public_key, ik.key_version FROM e2ee_identity_keys ik INNER JOIN devices d ON d.id = (ik.user_id || '_' || ik.device_id) WHERE ik.user_id = ?1 AND d.is_revoked = 0")
                .bind(&[JsValue::from_str(uid)])?
                .all()
                .await?
                .results::<Value>()?;
            keys.extend(dev_rows);
        }
        return json_ok(&serde_json::json!({ "ok": true, "keys": keys }), origin);
    }

    if method == Method::Get && path == "/api/me" {
        let settings = db
            .prepare("SELECT * FROM user_settings WHERE user_id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .first::<UserSettingsRow>(None)
            .await?;
        let devices_raw = db
            .prepare("SELECT id, user_id, device_name, is_2fa_verified, is_revoked, last_active, created_at, COALESCE(ip_info, '') AS ip_info FROM devices WHERE user_id = ?1 AND is_revoked = 0 ORDER BY last_active DESC")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<Value>()?;
        let user_prefix = format!("{}_", ctx.user.id);
        let devices: Vec<Value> = devices_raw
            .into_iter()
            .map(|mut d| {
                if let Some(obj) = d.as_object_mut() {
                    let full_id = obj
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string();
                    let raw_id = full_id
                        .strip_prefix(&user_prefix)
                        .unwrap_or(&full_id)
                        .to_string();
                    obj.insert("raw_device_id".to_string(), Value::String(raw_id));
                }
                d
            })
            .collect();
        let mut safe_user = ctx.user.clone();
        safe_user.two_fa_secret = String::new();
        return json_ok(
            &serde_json::json!({
                "ok": true,
                "user": safe_user,
                "settings": settings,
                "requires_2fa": ctx.requires_2fa,
                "current_device_id": ctx.device_id,
                "current_raw_device_id": ctx.raw_device_id,
                "devices": devices
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/2fa/setup" {
        let secret = generate_totp_secret();
        db.prepare("UPDATE users SET two_fa_secret = ?1 WHERE id = ?2")
            .bind(&[JsValue::from_str(&secret), JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        return json_ok(&serde_json::json!({ "ok": true, "secret": secret }), origin);
    }

    if method == Method::Post && path == "/api/2fa/verify" {
        if !check_global_rate_limit(&db, &format!("2fa:{}", ctx.user.id), 6, 300_000).await {
            return json_err(
                429,
                "Nhap sai qua nhieu lan, khoa thu 2FA trong 5 phut",
                origin,
            );
        }
        let Ok(body) = req.json::<Verify2FaBody>().await else {
            return json_err(400, "Du lieu khong hop le", origin);
        };
        if ctx.user.two_fa_secret.is_empty()
            || !verify_totp_code(&ctx.user.two_fa_secret, &body.code)
        {
            return json_err(400, "Ma 2FA 6 so khong chinh xac", origin);
        }
        db.prepare("UPDATE users SET two_fa_enabled = 1 WHERE id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        db.prepare("UPDATE devices SET is_2fa_verified = 1 WHERE id = ?1")
            .bind(&[JsValue::from_str(&ctx.device_id)])?
            .run()
            .await?;
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/2fa/disable" {
        if !check_global_rate_limit(&db, &format!("2fa:disable:{}", ctx.user.id), 6, 300_000).await {
            return json_err(
                429,
                "Nhap sai qua nhieu lan, khoa thu tat 2FA trong 5 phut",
                origin,
            );
        }
        let Ok(body) = req.json::<Verify2FaBody>().await else {
            return json_err(400, "Du lieu khong hop le", origin);
        };
        if ctx.user.two_fa_enabled == 0 {
            return json_err(400, "2FA chua duoc bat tren tai khoan nay", origin);
        }
        if ctx.user.two_fa_secret.is_empty()
            || !verify_totp_code(&ctx.user.two_fa_secret, &body.code)
        {
            return json_err(400, "Ma 2FA 6 so khong chinh xac", origin);
        }
        db.prepare("UPDATE users SET two_fa_enabled = 0, two_fa_secret = '' WHERE id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        db.prepare("UPDATE devices SET is_2fa_verified = 1 WHERE user_id = ?1")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/devices/revoke" {
        let Ok(body) = req.json::<RevokeDeviceBody>().await else {
            return json_err(400, "Du lieu khong hop le", origin);
        };
        let user_prefix = format!("{}_", ctx.user.id);
        let raw_curr_dev = ctx.raw_device_id.as_str();
        let mut rotated = false;

        if body.all_others.unwrap_or(false) {
            db.prepare("UPDATE devices SET is_revoked = 1, last_active = ?1 WHERE user_id = ?2 AND id != ?3")
                .bind(&[
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&ctx.device_id),
                ])?
                .run()
                .await?;
            let _ = db
                .prepare("DELETE FROM e2ee_identity_keys WHERE user_id = ?1 AND device_id != ?2")
                .bind(&[
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(raw_curr_dev),
                ])?
                .run()
                .await;
            let _ = db
                .prepare("DELETE FROM e2ee_room_keys WHERE user_id = ?1 AND device_id != ?2")
                .bind(&[
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(raw_curr_dev),
                ])?
                .run()
                .await;
            let kick_payload = serde_json::json!({
                "type": "session_kicked",
                "active_device_id": raw_curr_dev,
                "ts": now
            })
            .to_string();
            crate::notify_user_inbox(env, &ctx.user.id, &kick_payload).await;
            rotated = true;
        } else if let Some(target_dev) = body.device_id {
            let raw_target = target_dev.strip_prefix(&user_prefix).unwrap_or(&target_dev);
            let full_target = if target_dev.starts_with(&user_prefix) {
                target_dev.clone()
            } else {
                format!("{}_{}", ctx.user.id, target_dev)
            };
            db.prepare(
                "UPDATE devices SET is_revoked = 1, last_active = ?1 WHERE user_id = ?2 AND (id = ?3 OR id = ?4)",
            )
            .bind(&[
                JsValue::from_f64(now as f64),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&full_target),
                JsValue::from_str(raw_target),
            ])?
            .run()
            .await?;
            let _ = db
                .prepare("DELETE FROM e2ee_identity_keys WHERE user_id = ?1 AND device_id = ?2")
                .bind(&[
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(raw_target),
                ])?
                .run()
                .await;
            let _ = db
                .prepare("DELETE FROM e2ee_room_keys WHERE user_id = ?1 AND device_id = ?2")
                .bind(&[
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(raw_target),
                ])?
                .run()
                .await;
            let kick_payload = serde_json::json!({
                "type": "session_kicked",
                "revoked_device_id": raw_target,
                "active_device_id": raw_curr_dev,
                "ts": now
            })
            .to_string();
            crate::notify_user_inbox(env, &ctx.user.id, &kick_payload).await;
            rotated = true;
        }

        if rotated {
            let user_chats = db
                .prepare("SELECT chat_id FROM chat_members WHERE user_id = ?1")
                .bind(&[JsValue::from_str(&ctx.user.id)])?
                .all()
                .await?
                .results::<Value>()?;
            for row in user_chats {
                if let Some(cid) = row.get("chat_id").and_then(|v| v.as_str()) {
                    let _ = db
                        .prepare("UPDATE chats SET current_key_version = COALESCE(current_key_version, 1) + 1 WHERE id = ?1")
                        .bind(&[JsValue::from_str(cid)])?
                        .run()
                        .await;
                    let members = db
                        .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1")
                        .bind(&[JsValue::from_str(cid)])?
                        .all()
                        .await?
                        .results::<Value>()?;
                    let rot_msg = serde_json::json!({
                        "type": "e2ee_key_rotation",
                        "chat_id": cid,
                        "reason": "device_revoked",
                        "ts": now
                    })
                    .to_string();
                    for m in members {
                        if let Some(uid) = m.get("user_id").and_then(|v| v.as_str()) {
                            crate::notify_user_inbox(env, uid, &rot_msg).await;
                        }
                    }
                }
            }
        }
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Put && path == "/api/settings" {
        let Ok(body) = req.json::<UpdateSettingsBody>().await else {
            return json_err(400, "Du lieu cai dat khong hop le", origin);
        };
        let has_profile_update = body.display_name.is_some()
            || body.username.is_some()
            || body.bio.is_some()
            || body.avatar_url.is_some();
        if has_profile_update {
            let display_name = body
                .display_name
                .unwrap_or_else(|| ctx.user.display_name.clone());
            let mut username = body
                .username
                .unwrap_or_else(|| ctx.user.username.clone())
                .trim()
                .to_lowercase();
            if !username.is_empty() && !username.starts_with('@') {
                username = format!("@{}", username);
            }
            let bio = body
                .bio
                .unwrap_or_else(|| ctx.user.bio.clone())
                .chars()
                .take(240)
                .collect::<String>();
            let raw_avatar = body
                .avatar_url
                .unwrap_or_else(|| ctx.user.avatar_url.clone())
                .trim()
                .to_string();
            let avatar_url = if raw_avatar.is_empty()
                || ((raw_avatar.starts_with("/api/profile/avatar/")
                    || raw_avatar.starts_with("https://"))
                    && raw_avatar.len() <= 300)
            {
                raw_avatar
            } else {
                return json_err(400, "URL anh dai dien khong hop le", origin);
            };

            if db
                .prepare("UPDATE users SET display_name = ?1, username = ?2, bio = ?3, avatar_url = ?4 WHERE id = ?5")
                .bind(&[
                    JsValue::from_str(&display_name),
                    JsValue::from_str(&username),
                    JsValue::from_str(&bio),
                    JsValue::from_str(&avatar_url),
                    JsValue::from_str(&ctx.user.id),
                ])?
                .run()
                .await
                .is_err()
            {
                return json_err(409, "Username nay da co nguoi su dung", origin);
            }
        }

        let retention = sanitize_retention(body.default_retention_days.unwrap_or(29));
        let who_msg = body.who_can_message.unwrap_or_else(|| "everyone".into());
        let who_call = body.who_can_call.unwrap_or_else(|| "everyone".into());
        let hide_online = if body.hide_online_status.unwrap_or(0) != 0 {
            1.0
        } else {
            0.0
        };

        db.prepare("INSERT INTO user_settings (user_id, default_retention_days, who_can_message, who_can_call, hide_online_status, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(user_id) DO UPDATE SET default_retention_days = excluded.default_retention_days, who_can_message = excluded.who_can_message, who_can_call = excluded.who_can_call, hide_online_status = excluded.hide_online_status, updated_at = excluded.updated_at")
            .bind(&[
                JsValue::from_str(&ctx.user.id),
                JsValue::from_f64(retention as f64),
                JsValue::from_str(&who_msg),
                JsValue::from_str(&who_call),
                JsValue::from_f64(hide_online),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;

        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/profile/avatar" {
        let bytes = req.bytes().await?;
        if bytes.is_empty() || bytes.len() > 5_242_880 {
            return json_err(400, "Anh dai dien phai nho hon 5MB", origin);
        }
        let file_name = format!("{}_{}.jpg", ctx.user.id, now);
        let r2_key = format!("avatars/{}", file_name);
        let bucket = env.bucket("MEDIA_BUCKET")?;
        bucket.put(&r2_key, bytes).execute().await?;

        let avatar_url = format!("/api/profile/avatar/{}", file_name);
        db.prepare("UPDATE users SET avatar_url = ?1 WHERE id = ?2")
            .bind(&[
                JsValue::from_str(&avatar_url),
                JsValue::from_str(&ctx.user.id),
            ])?
            .run()
            .await?;

        return json_ok(
            &serde_json::json!({ "ok": true, "avatar_url": avatar_url }),
            origin,
        );
    }

    if method == Method::Get && path.starts_with("/api/profile/avatar/") {
        let file_name = path.trim_start_matches("/api/profile/avatar/");
        if file_name.is_empty() || file_name.contains("..") || file_name.contains('/') {
            return json_err(400, "Ten tep khong hop le", origin);
        }
        let r2_key = format!("avatars/{}", file_name);
        let bucket = env.bucket("MEDIA_BUCKET")?;
        let Some(obj) = bucket.get(&r2_key).execute().await? else {
            return json_err(404, "Khong tim thay anh dai dien", origin);
        };
        let Some(body) = obj.body() else {
            return json_err(404, "Du lieu anh trong", origin);
        };
        let data = body.bytes().await?;
        let mut resp = Response::from_bytes(data)?;
        let _ = resp.headers_mut().set("Content-Type", "image/jpeg");
        let _ = resp
            .headers_mut()
            .set("Cache-Control", "public, max-age=86400");
        let _ = resp
            .headers_mut()
            .set("Access-Control-Allow-Origin", origin);
        return Ok(resp);
    }

    if method == Method::Get && path == "/api/users/search" {
        let url = req.url()?;
        let raw_q = url
            .query_pairs()
            .find(|(k, _)| k == "q")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let q = raw_q.trim_start_matches('@').trim();
        if q.is_empty() {
            return json_ok(&serde_json::json!({ "ok": true, "users": [] }), origin);
        }
        let pattern = format!("%{}%", q);
        let rows = db
            .prepare("SELECT id, '' AS email, username, display_name, avatar_url, bio, last_seen, is_disabled, '' AS two_fa_secret, two_fa_enabled, created_at FROM users WHERE id != ?1 AND is_disabled = 0 AND (LOWER(REPLACE(username, '@', '')) LIKE ?2 OR LOWER(display_name) LIKE ?2 OR LOWER(email) = ?3) LIMIT 25")
            .bind(&[
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&pattern),
                JsValue::from_str(q),
            ])?
            .all()
            .await?
            .results::<UserRow>()?;
        return json_ok(&serde_json::json!({ "ok": true, "users": rows }), origin);
    }

    if method == Method::Get
        && path.starts_with("/api/users/")
        && !path.ends_with("/search")
        && !path.ends_with("/me")
        && !path.ends_with("/blocked")
        && !path.ends_with("/contacts")
        && !path.ends_with("/e2ee-key")
    {
        let target_uid = path.trim_start_matches("/api/users/").trim();
        if !target_uid.is_empty() && !target_uid.contains('/') {
            let user_opt = db
                .prepare("SELECT id, '' AS email, username, display_name, avatar_url, bio, last_seen, is_disabled, '' AS two_fa_secret, two_fa_enabled, created_at FROM users WHERE id = ?1 AND is_disabled = 0 LIMIT 1")
                .bind(&[JsValue::from_str(target_uid)])?
                .first::<UserRow>(None)
                .await?;
            let Some(u) = user_opt else {
                return json_err(404, "Khong tim thay nguoi dung", origin);
            };
            return json_ok(&serde_json::json!({ "ok": true, "user": u }), origin);
        }
    }

    json_err(404, "Not found", origin)
}
