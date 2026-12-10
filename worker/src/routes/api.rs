use crate::middleware::security::{check_rate_limit, generate_totp_secret, json_err, json_ok, now_ms, verify_totp_code, validate_message_security, validate_upload_security};
use crate::models::{
    AcceptContactBody, AuthContext, ChatMemberInfo, ChatRow, ContactRow, MessageRow,
    PushSubscribeBody, RingCallBody, SaveContactBody, UserRow, UserSettingsRow,
};
use crate::services::r2_signer::{build_r2_presigned_url, presign_r2_multipart_abort, presign_r2_multipart_complete, presign_r2_multipart_init, presign_r2_multipart_part};
use serde::Deserialize;
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

#[derive(Deserialize)]
struct Verify2FaBody {
    code: String,
}

#[derive(Deserialize)]
struct RevokeDeviceBody {
    device_id: Option<String>,
    all_others: Option<bool>,
}

#[derive(Deserialize)]
struct UpdateSettingsBody {
    display_name: Option<String>,
    username: Option<String>,
    bio: Option<String>,
    avatar_url: Option<String>,
    default_retention_days: Option<i64>,
    who_can_message: Option<String>,
    who_can_call: Option<String>,
    hide_online_status: Option<i64>,
}

#[derive(Deserialize)]
struct CreateChatBody {
    chat_type: String,
    title: Option<String>,
    target_user_id: Option<String>,
    member_ids: Option<Vec<String>>,
    retention_days: Option<i64>,
}

#[derive(Deserialize)]
struct JoinChatBody {
    invite_code: String,
}

#[derive(Deserialize)]
struct SendMessageBody {
    content: String,
    msg_type: Option<String>,
    reply_to_id: Option<String>,
    media_key: Option<String>,
}

#[derive(Deserialize)]
struct EditMessageBody {
    content: String,
}

#[derive(Deserialize)]
struct ReadReceiptBody {
    last_read_msg_id: String,
}

#[derive(Deserialize)]
struct ReactBody {
    emoji: String,
}

#[derive(Deserialize)]
struct RetentionBody {
    retention_days: i64,
}

#[derive(Deserialize)]
struct SafetyBody {
    target_user_id: Option<String>,
    target_msg_id: Option<String>,
    kind: String,
    reason: Option<String>,
}

#[derive(Deserialize)]
struct PresignUploadBody {
    chat_id: String,
    file_name: String,
    mime_type: String,
    size_bytes: i64,
}

#[derive(Deserialize)]
struct MultipartInitBody {
    chat_id: String,
    file_name: String,
    mime_type: String,
    size_bytes: i64,
}

#[derive(Deserialize)]
struct MultipartSignPartsBody {
    media_key: String,
    upload_id: String,
    part_numbers: Vec<u32>,
}

#[derive(Deserialize)]
struct MultipartPartEtag {
    part_number: u32,
    etag: String,
}

#[derive(Deserialize)]
struct MultipartCompleteBody {
    media_key: String,
    upload_id: String,
    parts: Vec<MultipartPartEtag>,
}

#[derive(Deserialize)]
struct MultipartAbortBody {
    media_key: String,
    upload_id: String,
}

#[derive(Deserialize)]
struct MultipartOwnerRow {
    chat_id: String,
    uploader_id: String,
    is_attached: i64,
}

#[derive(Debug, Deserialize)]
struct UpsertIdentityKeyBody {
    public_key: String,
    #[serde(default)]
    device_id: Option<String>,
    #[serde(default)]
    device_name: Option<String>,
    #[serde(default)]
    encrypted_private_key: Option<String>,
    #[serde(default)]
    key_salt: Option<String>,
    #[serde(default)]
    key_version: Option<i64>,
}

#[derive(Deserialize)]
struct BatchPublicKeysBody {
    user_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RoomKeyEnvelopeItem {
    user_id: String,
    #[serde(default)]
    device_id: String,
    encrypted_room_key: String,
    #[serde(default)]
    key_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct UpsertRoomKeysBody {
    envelopes: Vec<RoomKeyEnvelopeItem>,
    #[serde(default)]
    key_version: Option<i64>,
    #[serde(default)]
    rotate: Option<bool>,
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml[start..end].trim().to_string())
}

fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[derive(Deserialize)]
struct MediaMetaRow {
    media_key: String,
    chat_id: String,
    file_name: String,
    mime_type: String,
    size_bytes: i64,
    expires_at: i64,
}

fn sanitize_file_name(name: &str) -> String {
    if name.trim().to_ascii_lowercase().ends_with(".enc") {
        return "encrypted.enc".to_string();
    }
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "file.bin".to_string()
    } else {
        cleaned
    }
}

fn gen_id(prefix: &str) -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    format!("{}_{}", prefix, hex::encode(b))
}

fn sanitize_retention(days: i64) -> i64 {
    match days {
        1 | 7 | 29 => days,
        _ => 29,
    }
}

async fn is_blocked_between(db: &D1Database, user_a: &str, user_b: &str) -> Result<bool> {
    let hit = db
        .prepare("SELECT id FROM blocks_reports WHERE kind = 'block' AND ((reporter_id = ?1 AND target_user_id = ?2) OR (reporter_id = ?2 AND target_user_id = ?1)) LIMIT 1")
        .bind(&[JsValue::from_str(user_a), JsValue::from_str(user_b)])?
        .first::<Value>(None)
        .await?;
    Ok(hit.is_some())
}

async fn check_contact_policy(
    db: &D1Database,
    sender_id: &str,
    target_id: &str,
    is_call: bool,
) -> std::result::Result<(), String> {
    if is_blocked_between(db, sender_id, target_id)
        .await
        .map_err(|e| e.to_string())?
    {
        return Err("Khong the thuc hien do da chan lien he".into());
    }
    let settings = db
        .prepare("SELECT * FROM user_settings WHERE user_id = ?1")
        .bind(&[JsValue::from_str(target_id)])
        .map_err(|e| e.to_string())?
        .first::<UserSettingsRow>(None)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(s) = settings {
        let rule = if is_call { &s.who_can_call } else { &s.who_can_message };
        if rule == "nobody" {
            return Err("Nguoi dung nay da tat nhan tin nhan / cuoc goi tu nguoi la".into());
        }
        if rule == "contacts" {
            let is_friend = db
                .prepare("SELECT owner_id FROM contacts WHERE owner_id = ?1 AND contact_user_id = ?2 AND status = 'accepted' LIMIT 1")
                .bind(&[JsValue::from_str(target_id), JsValue::from_str(sender_id)])
                .map_err(|e| e.to_string())?
                .first::<Value>(None)
                .await
                .map_err(|e| e.to_string())?;
            if is_friend.is_none() {
                return Err("Nguoi dung nay chi nhan tin nhan / cuoc goi tu ban be da ket ban".into());
            }
        }
    }
    Ok(())
}

async fn ensure_direct_chat(
    db: &D1Database,
    user_a: &str,
    user_b: &str,
    retention_days: i64,
    now: i64,
) -> Result<ChatRow> {
    if user_a == user_b {
        return Err(worker::Error::RustError("Cannot create direct chat with yourself".into()));
    }
    if let Some(mut existing) = db
        .prepare("SELECT c.* FROM chats c INNER JOIN chat_members m1 ON c.id = m1.chat_id INNER JOIN chat_members m2 ON c.id = m2.chat_id WHERE c.chat_type = 'direct' AND m1.user_id = ?1 AND m2.user_id = ?2 LIMIT 1")
        .bind(&[JsValue::from_str(user_a), JsValue::from_str(user_b)])?
        .first::<ChatRow>(None)
        .await?
    {
        existing.peer_user_id = user_b.to_string();
        if let Some(peer) = db
            .prepare("SELECT display_name, last_seen FROM users WHERE id = ?1")
            .bind(&[JsValue::from_str(user_b)])?
            .first::<Value>(None)
            .await?
        {
            if let Some(pname) = peer.get("display_name").and_then(|v| v.as_str()) {
                existing.title = pname.to_string();
            }
            let last_seen = peer.get("last_seen").and_then(|v| v.as_i64()).unwrap_or(0);
            existing.peer_online = (now - last_seen) < 120_000;
        }
        return Ok(existing);
    }

    let target_user = db
        .prepare("SELECT * FROM users WHERE id = ?1")
        .bind(&[JsValue::from_str(user_b)])?
        .first::<UserRow>(None)
        .await?
        .ok_or_else(|| Error::RustError("Khong tim thay nguoi dung".into()))?;

    let chat_id = gen_id("chat");
    let invite_code = gen_id("inv");
    let retention = sanitize_retention(retention_days);

    db.prepare("INSERT INTO chats (id, chat_type, title, retention_days, invite_code, created_by, created_at) VALUES (?1, 'direct', ?2, ?3, ?4, ?5, ?6)")
        .bind(&[
            JsValue::from_str(&chat_id),
            JsValue::from_str(&target_user.display_name),
            JsValue::from_f64(retention as f64),
            JsValue::from_str(&invite_code),
            JsValue::from_str(user_a),
            JsValue::from_f64(now as f64),
        ])?
        .run()
        .await?;

    for uid in [user_a, user_b] {
        db.prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)")
            .bind(&[JsValue::from_str(&chat_id), JsValue::from_str(uid), JsValue::from_f64(now as f64)])?
            .run()
            .await?;
    }

    let mut created = db
        .prepare("SELECT * FROM chats WHERE id = ?1")
        .bind(&[JsValue::from_str(&chat_id)])?
        .first::<ChatRow>(None)
        .await?
        .ok_or_else(|| Error::RustError("Loi tao phong chat".into()))?;
    created.peer_user_id = user_b.to_string();
    created.title = target_user.display_name;
    created.peer_online = (now - target_user.last_seen) < 120_000;
    Ok(created)
}

pub async fn handle_api(mut req: Request, env: &Env, ctx: &AuthContext, origin: &str) -> Result<Response> {
    let path = req.path();
    let method = req.method();
    let db = env.d1("DB")?;
    let now = now_ms();

    if path == "/api/session/claim" && method == Method::Post {
        return json_ok(&serde_json::json!({ "ok": true, "device_id": ctx.device_id }), origin);
    }

    if !check_rate_limit(&format!("api:{}", ctx.user.id), 180, 60_000) {
        return json_err(429, "Ban thao tac qua nhanh, vui long thu lai sau it phut", origin);
    }

    if ctx.requires_2fa && path != "/api/me" && path != "/api/2fa/verify" {
        return json_err(403, "Yeu cau xac thuc ma 2FA 6 so cho thiet bi moi", origin);
    }

    let _ = db
        .prepare("UPDATE users SET last_seen = ?1 WHERE id = ?2")
        .bind(&[JsValue::from_f64(now as f64), JsValue::from_str(&ctx.user.id)])?
        .run()
        .await;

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
        return json_ok(&serde_json::json!({ "ok": true, "bundle": row, "device_keys": device_keys }), origin);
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
        return json_ok(&serde_json::json!({ "ok": true, "device_id": target_dev }), origin);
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
        let devices = db
            .prepare("SELECT id, user_id, device_name, is_2fa_verified, is_revoked, last_active, created_at, COALESCE(ip_info, '') AS ip_info FROM devices WHERE user_id = ?1 AND is_revoked = 0 ORDER BY last_active DESC")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<Value>()?;
        let mut safe_user = ctx.user.clone();
        safe_user.two_fa_secret = String::new();
        return json_ok(
            &serde_json::json!({
                "ok": true,
                "user": safe_user,
                "settings": settings,
                "requires_2fa": ctx.requires_2fa,
                "current_device_id": ctx.device_id,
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
        if !check_rate_limit(&format!("2fa:{}", ctx.user.id), 6, 300_000) {
            return json_err(429, "Nhap sai qua nhieu lan, khoa thu 2FA trong 5 phut", origin);
        }
        let Ok(body) = req.json::<Verify2FaBody>().await else {
            return json_err(400, "Du lieu khong hop le", origin);
        };
        if ctx.user.two_fa_secret.is_empty() || !verify_totp_code(&ctx.user.two_fa_secret, &body.code) {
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

    if method == Method::Post && path == "/api/devices/revoke" {
        let Ok(body) = req.json::<RevokeDeviceBody>().await else {
            return json_err(400, "Du lieu khong hop le", origin);
        };
        let user_prefix = format!("{}_", ctx.user.id);
        let raw_curr_dev = ctx.raw_device_id.as_str();
        let mut rotated = false;

        if body.all_others.unwrap_or(false) {
            db.prepare("UPDATE devices SET is_revoked = 1 WHERE user_id = ?1 AND id != ?2")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&ctx.device_id)])?
                .run()
                .await?;
            let _ = db
                .prepare("DELETE FROM e2ee_identity_keys WHERE user_id = ?1 AND device_id != ?2")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(raw_curr_dev)])?
                .run()
                .await;
            let _ = db
                .prepare("DELETE FROM e2ee_room_keys WHERE user_id = ?1 AND device_id != ?2")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(raw_curr_dev)])?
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
            db.prepare("UPDATE devices SET is_revoked = 1 WHERE user_id = ?1 AND (id = ?2 OR id = ?3)")
                .bind(&[
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&full_target),
                    JsValue::from_str(raw_target),
                ])?
                .run()
                .await?;
            let _ = db
                .prepare("DELETE FROM e2ee_identity_keys WHERE user_id = ?1 AND device_id = ?2")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(raw_target)])?
                .run()
                .await;
            let _ = db
                .prepare("DELETE FROM e2ee_room_keys WHERE user_id = ?1 AND device_id = ?2")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(raw_target)])?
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
            let display_name = body.display_name.unwrap_or_else(|| ctx.user.display_name.clone());
            let mut username = body.username.unwrap_or_else(|| ctx.user.username.clone()).trim().to_lowercase();
            if !username.is_empty() && !username.starts_with('@') {
                username = format!("@{}", username);
            }
            let bio = body.bio.unwrap_or_else(|| ctx.user.bio.clone()).chars().take(240).collect::<String>();
            let raw_avatar = body.avatar_url.unwrap_or_else(|| ctx.user.avatar_url.clone()).trim().to_string();
            let avatar_url = if raw_avatar.is_empty()
                || ((raw_avatar.starts_with("/api/profile/avatar/") || raw_avatar.starts_with("https://")) && raw_avatar.len() <= 300)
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
        let hide_online = if body.hide_online_status.unwrap_or(0) != 0 { 1.0 } else { 0.0 };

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
            .bind(&[JsValue::from_str(&avatar_url), JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;

        return json_ok(&serde_json::json!({ "ok": true, "avatar_url": avatar_url }), origin);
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
        let _ = resp.headers_mut().set("Cache-Control", "public, max-age=86400");
        let _ = resp.headers_mut().set("Access-Control-Allow-Origin", origin);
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

    if method == Method::Get && path.starts_with("/api/users/") && !path.ends_with("/search") && !path.ends_with("/me") && !path.ends_with("/blocked") && !path.ends_with("/contacts") && !path.ends_with("/e2ee-key") {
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

    if method == Method::Get && path == "/api/chats" {
        let mut chats = db
            .prepare("SELECT c.* FROM chats c INNER JOIN chat_members m ON c.id = m.chat_id WHERE m.user_id = ?1 AND (m.cleared_at = 0 OR EXISTS (SELECT 1 FROM messages msg WHERE msg.chat_id = c.id AND msg.created_at > m.cleared_at AND (msg.expires_at = 0 OR msg.expires_at > ?2))) ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE chat_id = c.id AND created_at > m.cleared_at), c.created_at) DESC")
            .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_f64(now as f64)])?
            .all()
            .await?
            .results::<ChatRow>()?;

        for c in &mut chats {
            let unread = db
                .prepare("SELECT COUNT(*) AS cnt FROM messages WHERE chat_id = ?1 AND sender_id != ?2 AND (expires_at = 0 OR expires_at > ?3) AND created_at > COALESCE((SELECT created_at FROM messages WHERE id = (SELECT last_read_msg_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2)), (SELECT last_read_at FROM chat_members WHERE chat_id = ?1 AND user_id = ?2), 0)")
                .bind(&[
                    JsValue::from_str(&c.id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_f64(now as f64),
                ])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("cnt").and_then(|n| n.as_i64()))
                .unwrap_or(0);
            c.unread_count = unread;

            if let Some(last_msg) = db
                .prepare("SELECT content, msg_type, created_at FROM messages WHERE chat_id = ?1 AND (expires_at = 0 OR expires_at > ?2) AND created_at > COALESCE((SELECT cleared_at FROM chat_members WHERE chat_id = ?1 AND user_id = ?3), 0) ORDER BY created_at DESC LIMIT 1")
                .bind(&[
                    JsValue::from_str(&c.id),
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(&ctx.user.id),
                ])?
                .first::<Value>(None)
                .await?
            {
                c.last_message = last_msg.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
                c.last_msg_type = last_msg.get("msg_type").and_then(|v| v.as_str()).unwrap_or("text").to_string();
                c.last_message_at = last_msg.get("created_at").and_then(|v| v.as_i64()).unwrap_or(0);
            }

            if c.chat_type == "direct" {
                if let Some(peer) = db
                    .prepare("SELECT u.id, u.display_name, u.last_seen, COALESCE(s.hide_online_status, 0) AS hide_online FROM chat_members m INNER JOIN users u ON m.user_id = u.id LEFT JOIN user_settings s ON u.id = s.user_id WHERE m.chat_id = ?1 AND m.user_id != ?2 LIMIT 1")
                    .bind(&[JsValue::from_str(&c.id), JsValue::from_str(&ctx.user.id)])?
                    .first::<Value>(None)
                    .await?
                {
                    c.peer_user_id = peer.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if let Some(pname) = peer.get("display_name").and_then(|v| v.as_str()) {
                        c.title = pname.to_string();
                    }
                    let last_seen = peer.get("last_seen").and_then(|v| v.as_i64()).unwrap_or(0);
                    let hide = peer.get("hide_online").and_then(|v| v.as_i64()).unwrap_or(0);
                    c.peer_online = hide == 0 && (now - last_seen) < 120_000;
                }
            }
        }
        return json_ok(&serde_json::json!({ "ok": true, "chats": chats }), origin);
    }

    if method == Method::Post && path == "/api/chats" {
        let Ok(body) = req.json::<CreateChatBody>().await else {
            return json_err(400, "Du lieu tao phong chat loi", origin);
        };
        let retention = sanitize_retention(body.retention_days.unwrap_or(29));

        if body.chat_type == "direct" {
            let Some(target_id) = body.target_user_id else {
                return json_err(400, "Thieu nguoi nhan", origin);
            };
            if let Err(msg) = check_contact_policy(&db, &ctx.user.id, &target_id, false).await {
                return json_err(403, &msg, origin);
            }
            let chat = ensure_direct_chat(&db, &ctx.user.id, &target_id, retention, now).await?;
            return json_ok(&serde_json::json!({ "ok": true, "chat": chat }), origin);
        }

        let chat_id = gen_id("chat");
        let invite_code = gen_id("inv");
        let kind = if body.chat_type == "channel" { "channel" } else { "group" };
        let title = body.title.unwrap_or_else(|| "Nhom moi".into());
        db.prepare("INSERT INTO chats (id, chat_type, title, retention_days, invite_code, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .bind(&[
                JsValue::from_str(&chat_id),
                JsValue::from_str(kind),
                JsValue::from_str(&title),
                JsValue::from_f64(retention as f64),
                JsValue::from_str(&invite_code),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;
        db.prepare("INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)")
            .bind(&[JsValue::from_str(&chat_id), JsValue::from_str(&ctx.user.id), JsValue::from_f64(now as f64)])?
            .run()
            .await?;
        if let Some(members) = body.member_ids {
            for m_id in members {
                if m_id != ctx.user.id {
                    let _ = db
                        .prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)")
                        .bind(&[JsValue::from_str(&chat_id), JsValue::from_str(&m_id), JsValue::from_f64(now as f64)])?
                        .run()
                        .await;
                }
            }
        }

        let created = db
            .prepare("SELECT * FROM chats WHERE id = ?1")
            .bind(&[JsValue::from_str(&chat_id)])?
            .first::<ChatRow>(None)
            .await?;
        return json_ok(&serde_json::json!({ "ok": true, "chat": created }), origin);
    }

    if method == Method::Post && path == "/api/chats/join" {
        let Ok(body) = req.json::<JoinChatBody>().await else {
            return json_err(400, "Ma moi khong hop le", origin);
        };
        let code = body.invite_code.trim();
        let chat = db
            .prepare("SELECT * FROM chats WHERE invite_code = ?1 AND chat_type != 'direct' LIMIT 1")
            .bind(&[JsValue::from_str(code)])?
            .first::<ChatRow>(None)
            .await?;
        let Some(c) = chat else {
            return json_err(404, "Ma moi nhom/kenh khong ton tai", origin);
        };
        db.prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)")
            .bind(&[JsValue::from_str(&c.id), JsValue::from_str(&ctx.user.id), JsValue::from_f64(now as f64)])?
            .run()
            .await?;
        let existing_members = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id != ?2")
            .bind(&[JsValue::from_str(&c.id), JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<Value>()?;
        let req_payload = serde_json::json!({
            "type": "e2ee_key_request",
            "chat_id": c.id,
            "sender_id": ctx.user.id,
            "ts": now
        })
        .to_string();
        for m in existing_members {
            if let Some(uid) = m.get("user_id").and_then(|v| v.as_str()) {
                crate::notify_user_inbox(env, uid, &req_payload).await;
            }
        }
        return json_ok(&serde_json::json!({ "ok": true, "chat": c }), origin);
    }

    if let Some(rest) = path.strip_prefix("/api/chats/") {
        let segs: Vec<&str> = rest.split('/').collect();
        let chat_id = segs[0];
        let member_role = db
            .prepare("SELECT role FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("role").and_then(|r| r.as_str()).map(|s| s.to_string()));

        let Some(role) = member_role else {
            return json_err(403, "Ban khong thuoc cuoc tro chuyen nay", origin);
        };

        if segs.len() == 1 && method == Method::Get {
            let chat_opt = db
                .prepare("SELECT * FROM chats WHERE id = ?1 LIMIT 1")
                .bind(&[JsValue::from_str(chat_id)])?
                .first::<ChatRow>(None)
                .await?;
            let Some(mut chat_row) = chat_opt else {
                return json_err(404, "Khong tim thay cuoc tro chuyen", origin);
            };
            let members = db
                .prepare("SELECT m.user_id, u.username, u.display_name, u.avatar_url, u.bio, u.last_seen, m.role, COALESCE(s.hide_online_status, 0) AS hide_online FROM chat_members m INNER JOIN users u ON m.user_id = u.id LEFT JOIN user_settings s ON u.id = s.user_id WHERE m.chat_id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .all()
                .await?
                .results::<Value>()?;
            let mut peer_obj: Value = Value::Null;
            if chat_row.chat_type == "direct" {
                if let Some(p) = members.iter().find(|m| m.get("user_id").and_then(|v| v.as_str()) != Some(ctx.user.id.as_str())) {
                    let pid = p.get("user_id").and_then(|v| v.as_str()).unwrap_or("");
                    let pname = p.get("display_name").and_then(|v| v.as_str()).unwrap_or("");
                    let last_seen = p.get("last_seen").and_then(|v| v.as_i64()).unwrap_or(0);
                    let hide = p.get("hide_online").and_then(|v| v.as_i64()).unwrap_or(0);
                    let online = hide == 0 && (now - last_seen) < 120_000;
                    chat_row.peer_user_id = pid.to_string();
                    if !pname.is_empty() {
                        chat_row.title = pname.to_string();
                    }
                    chat_row.peer_online = online;
                    peer_obj = serde_json::json!({
                        "id": pid,
                        "user_id": pid,
                        "username": p.get("username").and_then(|v| v.as_str()).unwrap_or(""),
                        "display_name": pname,
                        "avatar_url": p.get("avatar_url").and_then(|v| v.as_str()).unwrap_or(""),
                        "bio": p.get("bio").and_then(|v| v.as_str()).unwrap_or(""),
                        "last_seen": last_seen,
                        "online": online
                    });
                }
            }
            return json_ok(
                &serde_json::json!({
                    "ok": true,
                    "chat": chat_row,
                    "members": members,
                    "peer": peer_obj,
                    "user": peer_obj
                }),
                origin,
            );
        }

        if segs.len() == 2 && segs[1] == "e2ee-key" && method == Method::Get {
            let current_ver = db
                .prepare("SELECT COALESCE(current_key_version, 1) AS ver FROM chats WHERE id = ?1 LIMIT 1")
                .bind(&[JsValue::from_str(chat_id)])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("ver").and_then(|n| n.as_i64()))
                .unwrap_or(1)
                .max(1);

            let my_keys = db
                .prepare("SELECT chat_id, user_id, device_id, key_version, encrypted_room_key, sender_id, sender_device_id, updated_at FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2 AND device_id = ?3 ORDER BY key_version ASC")
                .bind(&[
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&ctx.raw_device_id),
                ])?
                .all()
                .await?
                .results::<Value>()?;

            let my_current_key = my_keys
                .iter()
                .find(|k| k.get("key_version").and_then(|v| v.as_i64()) == Some(current_ver))
                .cloned();

            let missing_devices = db
                .prepare("SELECT m.user_id, ik.device_id, ik.device_name, ik.public_key, ik.key_version FROM chat_members m INNER JOIN e2ee_identity_keys ik ON m.user_id = ik.user_id INNER JOIN devices d ON d.id = (ik.user_id || '_' || ik.device_id) LEFT JOIN e2ee_room_keys r ON r.chat_id = m.chat_id AND r.user_id = m.user_id AND r.device_id = ik.device_id AND r.key_version = ?2 WHERE m.chat_id = ?1 AND d.is_revoked = 0 AND r.device_id IS NULL")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_f64(current_ver as f64)])?
                .all()
                .await?
                .results::<Value>()?;

            let all_members = db
                .prepare("SELECT m.user_id, ik.device_id, ik.device_name, ik.public_key, ik.key_version FROM chat_members m INNER JOIN e2ee_identity_keys ik ON m.user_id = ik.user_id INNER JOIN devices d ON d.id = (ik.user_id || '_' || ik.device_id) WHERE m.chat_id = ?1 AND d.is_revoked = 0")
                .bind(&[JsValue::from_str(chat_id)])?
                .all()
                .await?
                .results::<Value>()?;

            let existing_holders = db
                .prepare("SELECT DISTINCT user_id FROM e2ee_room_keys WHERE chat_id = ?1 AND key_version = ?2 LIMIT 12")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_f64(current_ver as f64)])?
                .all()
                .await?
                .results::<Value>()?;
            let has_existing_room_key = !existing_holders.is_empty();
            if my_current_key.is_none() && has_existing_room_key {
                let req_payload = serde_json::json!({
                    "type": "e2ee_key_request",
                    "chat_id": chat_id,
                    "sender_id": ctx.user.id,
                    "ts": now
                })
                .to_string();
                for h in &existing_holders {
                    if let Some(uid) = h.get("user_id").and_then(|v| v.as_str()) {
                        crate::notify_user_inbox(env, uid, &req_payload).await;
                    }
                }
            }
            return json_ok(
                &serde_json::json!({
                    "ok": true,
                    "current_key_version": current_ver,
                    "has_existing_room_key": has_existing_room_key,
                    "key": my_current_key,
                    "room_key": my_current_key,
                    "keys": my_keys,
                    "missing_devices": missing_devices,
                    "missing_members": missing_devices,
                    "members": all_members
                }),
                origin,
            );
        }

        if segs.len() == 2 && segs[1] == "e2ee-key" && method == Method::Post {
            let Ok(body) = req.json::<UpsertRoomKeysBody>().await else {
                return json_err(400, "Du lieu khoa phong khong hop le", origin);
            };
            if body.envelopes.is_empty() || body.envelopes.len() > 500 {
                return json_err(400, "So luong phong bi khoa khong hop le", origin);
            }
            let current_ver = db
                .prepare("SELECT COALESCE(current_key_version, 1) AS ver FROM chats WHERE id = ?1 LIMIT 1")
                .bind(&[JsValue::from_str(chat_id)])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("ver").and_then(|n| n.as_i64()))
                .unwrap_or(1)
                .max(1);
            let wants_rotate = body.rotate.unwrap_or(false);
            let mut default_ver = body.key_version.unwrap_or(current_ver).max(1);
            let caller_has_current = db
                .prepare("SELECT 1 FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2 AND device_id = ?3 AND key_version = ?4 LIMIT 1")
                .bind(&[
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&ctx.raw_device_id),
                    JsValue::from_f64(current_ver as f64),
                ])?
                .first::<Value>(None)
                .await?
                .is_some();

            let mut did_rotate = false;
            if wants_rotate && caller_has_current {
                let next_ver = current_ver + 1;
                let _ = db
                    .prepare("UPDATE chats SET current_key_version = ?1 WHERE id = ?2 AND COALESCE(current_key_version, 1) = ?3")
                    .bind(&[
                        JsValue::from_f64(next_ver as f64),
                        JsValue::from_str(chat_id),
                        JsValue::from_f64(current_ver as f64),
                    ])?
                    .run()
                    .await;
                default_ver = next_ver;
                did_rotate = true;
            }

            let existing_cnt = db
                .prepare("SELECT COUNT(*) AS cnt FROM e2ee_room_keys WHERE chat_id = ?1 AND key_version = ?2")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_f64(default_ver as f64)])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("cnt").and_then(|n| n.as_i64()))
                .unwrap_or(0);
            let caller_has_key = db
                .prepare("SELECT 1 FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2 AND device_id = ?3 AND key_version = ?4 LIMIT 1")
                .bind(&[
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&ctx.raw_device_id),
                    JsValue::from_f64(default_ver as f64),
                ])?
                .first::<Value>(None)
                .await?
                .is_some();

            if existing_cnt > 0 && !caller_has_key && !did_rotate {
                let canonical_my_key = db
                    .prepare("SELECT chat_id, user_id, device_id, key_version, encrypted_room_key, sender_id, sender_device_id, updated_at FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2 AND device_id = ?3 AND key_version = ?4 LIMIT 1")
                    .bind(&[
                        JsValue::from_str(chat_id),
                        JsValue::from_str(&ctx.user.id),
                        JsValue::from_str(&ctx.raw_device_id),
                        JsValue::from_f64(default_ver as f64),
                    ])?
                    .first::<Value>(None)
                    .await
                    .unwrap_or(None);
                return json_ok(&serde_json::json!({
                    "ok": canonical_my_key.is_some(),
                    "pending_existing_key": canonical_my_key.is_none(),
                    "key": canonical_my_key,
                    "current_key_version": current_ver
                }), origin);
            }

            for env_item in &body.envelopes {
                let target_uid = env_item.user_id.trim();
                let wrapped = env_item.encrypted_room_key.trim();
                let item_ver = env_item.key_version.unwrap_or(default_ver).max(1);
                if target_uid.is_empty() || wrapped.is_empty() || wrapped.len() > 4096 {
                    continue;
                }
                let target_in_chat = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2 LIMIT 1")
                    .bind(&[JsValue::from_str(chat_id), JsValue::from_str(target_uid)])?
                    .first::<Value>(None)
                    .await?
                    .is_some();
                if !target_in_chat {
                    continue;
                }

                let target_dev = if !env_item.device_id.trim().is_empty() {
                    env_item.device_id.trim().to_string()
                } else {
                    db.prepare("SELECT device_id FROM e2ee_identity_keys WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT 1")
                        .bind(&[JsValue::from_str(target_uid)])?
                        .first::<Value>(None)
                        .await?
                        .and_then(|v| v.get("device_id").and_then(|s| s.as_str()).map(|s| s.to_string()))
                        .unwrap_or_default()
                };
                if target_dev.is_empty() {
                    continue;
                }

                let sql = "INSERT INTO e2ee_room_keys (chat_id, user_id, device_id, key_version, encrypted_room_key, sender_id, sender_device_id, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(chat_id, user_id, device_id, key_version) DO NOTHING";
                let _ = db
                    .prepare(sql)
                    .bind(&[
                        JsValue::from_str(chat_id),
                        JsValue::from_str(target_uid),
                        JsValue::from_str(&target_dev),
                        JsValue::from_f64(item_ver as f64),
                        JsValue::from_str(wrapped),
                        JsValue::from_str(&ctx.user.id),
                        JsValue::from_str(&ctx.raw_device_id),
                        JsValue::from_f64(now as f64),
                    ])?
                    .run()
                    .await?;
            }
            let canonical_my_key = db
                .prepare("SELECT chat_id, user_id, device_id, key_version, encrypted_room_key, sender_id, sender_device_id, updated_at FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2 AND device_id = ?3 AND key_version = ?4 LIMIT 1")
                .bind(&[
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&ctx.raw_device_id),
                    JsValue::from_f64(default_ver as f64),
                ])?
                .first::<Value>(None)
                .await
                .unwrap_or(None);
            let final_ver = if did_rotate { default_ver } else { current_ver };
            if did_rotate {
                let members = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1")
                    .bind(&[JsValue::from_str(chat_id)])?
                    .all()
                    .await?
                    .results::<Value>()?;
                let rot_msg = serde_json::json!({
                    "type": "e2ee_key_rotation",
                    "chat_id": chat_id,
                    "reason": "ratchet_epoch",
                    "key_version": final_ver,
                    "ts": now
                })
                .to_string();
                for m in members {
                    if let Some(uid) = m.get("user_id").and_then(|v| v.as_str()) {
                        if uid != ctx.user.id {
                            crate::notify_user_inbox(env, uid, &rot_msg).await;
                        }
                    }
                }
            }
            return json_ok(&serde_json::json!({ "ok": true, "key": canonical_my_key, "current_key_version": final_ver }), origin);
        }

        if segs.len() == 2 && segs[1] == "members" && method == Method::Get {
            let members = db
                .prepare("SELECT m.user_id, u.username, u.display_name, m.role, m.last_read_msg_id FROM chat_members m INNER JOIN users u ON m.user_id = u.id WHERE m.chat_id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .all()
                .await?
                .results::<ChatMemberInfo>()?;
            return json_ok(&serde_json::json!({ "ok": true, "members": members }), origin);
        }

        if segs.len() == 1 && method == Method::Delete {
            db.prepare("UPDATE chat_members SET cleared_at = ?1, last_read_msg_id = '', last_read_at = ?1 WHERE chat_id = ?2 AND user_id = ?3")
                .bind(&[
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                ])?
                .run()
                .await?;
            return json_ok(&serde_json::json!({ "ok": true, "cleared_at": now }), origin);
        }

        if segs.len() == 2 && segs[1] == "leave" && method == Method::Post {
            db.prepare("DELETE FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
                .run()
                .await?;
            let _ = db
                .prepare("DELETE FROM e2ee_room_keys WHERE chat_id = ?1 AND user_id = ?2")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
                .run()
                .await;
            let _ = db
                .prepare("UPDATE chats SET current_key_version = COALESCE(current_key_version, 1) + 1 WHERE id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .run()
                .await;
            let rem_members = db
                .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .all()
                .await?
                .results::<Value>()?;
            let rot_payload = serde_json::json!({
                "type": "e2ee_key_rotation",
                "chat_id": chat_id,
                "reason": "member_left",
                "left_user_id": ctx.user.id,
                "ts": now
            })
            .to_string();
            for m in rem_members {
                if let Some(uid) = m.get("user_id").and_then(|v| v.as_str()) {
                    crate::notify_user_inbox(env, uid, &rot_payload).await;
                }
            }
            return json_ok(&serde_json::json!({ "ok": true }), origin);
        }

        if segs.len() == 2 && segs[1] == "read" && method == Method::Post {
            if let Ok(body) = req.json::<ReadReceiptBody>().await {
                db.prepare("UPDATE chat_members SET last_read_msg_id = ?1, last_read_at = COALESCE((SELECT created_at FROM messages WHERE id = ?1), CAST(unixepoch() * 1000 AS INTEGER)) WHERE chat_id = ?2 AND user_id = ?3")
                    .bind(&[
                        JsValue::from_str(&body.last_read_msg_id),
                        JsValue::from_str(chat_id),
                        JsValue::from_str(&ctx.user.id),
                    ])?
                    .run()
                    .await?;
            }
            return json_ok(&serde_json::json!({ "ok": true }), origin);
        }

        if segs.len() == 2 && segs[1] == "retention" && method == Method::Put {
            let chat_kind = db
                .prepare("SELECT chat_type FROM chats WHERE id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("chat_type").and_then(|s| s.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| "direct".into());
            if chat_kind != "direct" && role != "owner" && role != "admin" {
                return json_err(403, "Chi quan tri vien moi duoc thay doi thoi gian tu huy", origin);
            }
            let Ok(body) = req.json::<RetentionBody>().await else {
                return json_err(400, "Du lieu retention loi", origin);
            };
            let days = sanitize_retention(body.retention_days);
            db.prepare("UPDATE chats SET retention_days = ?1 WHERE id = ?2")
                .bind(&[JsValue::from_f64(days as f64), JsValue::from_str(chat_id)])?
                .run()
                .await?;
            return json_ok(&serde_json::json!({ "ok": true, "retention_days": days }), origin);
        }

        if segs.len() == 2 && segs[1] == "messages" && method == Method::Get {
            let url = req.url()?;
            let before_ts = url
                .query_pairs()
                .find(|(k, _)| k == "before")
                .and_then(|(_, v)| v.parse::<i64>().ok())
                .unwrap_or(0);
            let cleared_at = db
                .prepare("SELECT cleared_at FROM chat_members WHERE chat_id = ?1 AND user_id = ?2 LIMIT 1")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
                .first::<Value>(None)
                .await?
                .and_then(|v| v.get("cleared_at").and_then(|n| n.as_i64()))
                .unwrap_or(0);
            let mut msgs = if before_ts > 0 {
                db.prepare("SELECT * FROM messages WHERE chat_id = ?1 AND created_at > ?2 AND created_at < ?3 AND (expires_at = 0 OR expires_at > ?4) ORDER BY created_at DESC LIMIT 80")
                    .bind(&[
                        JsValue::from_str(chat_id),
                        JsValue::from_f64(cleared_at as f64),
                        JsValue::from_f64(before_ts as f64),
                        JsValue::from_f64(now as f64),
                    ])?
                    .all()
                    .await?
                    .results::<MessageRow>()?
            } else {
                db.prepare("SELECT * FROM messages WHERE chat_id = ?1 AND created_at > ?2 AND (expires_at = 0 OR expires_at > ?3) ORDER BY created_at DESC LIMIT 80")
                    .bind(&[
                        JsValue::from_str(chat_id),
                        JsValue::from_f64(cleared_at as f64),
                        JsValue::from_f64(now as f64),
                    ])?
                    .all()
                    .await?
                    .results::<MessageRow>()?
            };
            msgs.reverse();
            return json_ok(&serde_json::json!({ "ok": true, "messages": msgs }), origin);
        }

        if segs.len() == 2 && segs[1] == "messages" && method == Method::Post {
            if !check_rate_limit(&format!("msg:{}", ctx.user.id), 60, 60_000) {
                return json_err(429, "Gui tin nhan qua nhanh, vui long cham lai", origin);
            }
            let chat = db
                .prepare("SELECT * FROM chats WHERE id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .first::<ChatRow>(None)
                .await?
                .ok_or_else(|| Error::RustError("Khong tim thay phong chat".into()))?;

            if chat.chat_type == "channel" && role != "owner" && role != "admin" {
                return json_err(403, "Chi Admin kenh moi duoc dang bai", origin);
            }

            if chat.chat_type == "direct" {
                if let Some(peer) = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id != ?2 LIMIT 1")
                    .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
                    .first::<Value>(None)
                    .await?
                    .and_then(|v| v.get("user_id").and_then(|s| s.as_str()).map(|s| s.to_string()))
                {
                    if is_blocked_between(&db, &ctx.user.id, &peer).await? {
                        return json_err(403, "Khong the gui tin nhan do da chan lien he", origin);
                    }
                }
            }

            let Ok(body) = req.json::<SendMessageBody>().await else {
                return json_err(400, "Tin nhan khong hop le", origin);
            };
            let msg_id = gen_id("msg");
            let msg_type = body.msg_type.unwrap_or_else(|| "text".into());
            let reply_to = body.reply_to_id.unwrap_or_default();
            let media_key = body.media_key.unwrap_or_default();
            let eff_days = sanitize_retention(chat.retention_days);
            let expires_at = now + eff_days * 86_400_000;

            if let Err(reason) = validate_message_security(&body.content) {
                return json_err(400, &reason, origin);
            }

            db.prepare("INSERT INTO messages (id, chat_id, sender_id, reply_to_id, content, msg_type, media_key, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
                .bind(&[
                    JsValue::from_str(&msg_id),
                    JsValue::from_str(chat_id),
                    JsValue::from_str(&ctx.user.id),
                    JsValue::from_str(&reply_to),
                    JsValue::from_str(&body.content),
                    JsValue::from_str(&msg_type),
                    JsValue::from_str(&media_key),
                    JsValue::from_f64(expires_at as f64),
                    JsValue::from_f64(now as f64),
                ])?
                .run()
                .await?;

            if !media_key.is_empty() {
                let _ = db
                    .prepare("UPDATE media_files SET is_attached = 1, expires_at = ?1 WHERE media_key = ?2 AND uploader_id = ?3")
                    .bind(&[
                        JsValue::from_f64(expires_at as f64),
                        JsValue::from_str(&media_key),
                        JsValue::from_str(&ctx.user.id),
                    ])?
                    .run()
                    .await;
            }

            let saved = db
                .prepare("SELECT * FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(&msg_id)])?
                .first::<MessageRow>(None)
                .await?;

            if let Some(ref saved_msg) = saved {
                let ws_evt = serde_json::json!({
                    "type": "chat_message",
                    "message": saved_msg
                })
                .to_string();
                if let Ok(ns) = env.durable_object("CHAT_ROOM") {
                    if let Ok(id) = ns.id_from_name(chat_id) {
                        if let Ok(stub) = id.get_stub() {
                            let mut init = RequestInit::new();
                            init.with_method(Method::Post).with_body(Some(JsValue::from_str(&ws_evt)));
                            if let Ok(b_req) = Request::new_with_init("https://internal/broadcast", &init) {
                                let _ = stub.fetch_with_request(b_req).await;
                            }
                        }
                    }
                }
            }

            if let Ok(other_rows) = db
                .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id != ?2")
                .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&ctx.user.id)])?
                .all()
                .await
            {
                if let Ok(others) = other_rows.results::<Value>() {
                    let preview = if msg_type == "image" {
                        "Đã gửi một hình ảnh".to_string()
                    } else if msg_type == "video" {
                        "Đã gửi một video".to_string()
                    } else if msg_type == "audio" {
                        "Đã gửi tin nhắn thoại".to_string()
                    } else if msg_type == "location" {
                        "Đã chia sẻ vị trí GPS".to_string()
                    } else if msg_type == "file" {
                        "Đã gửi một tệp đính kèm".to_string()
                    } else if body.content.starts_with("hg_e2ee:v1:")
                        || body.content.starts_with("hg_e2ee:v2:") || body.content.starts_with("hg_e2ee:v3:")
                        || body.content.starts_with("e2ee:v1:")
                        || body.content.starts_with("hg_e2ee_file:v1:")
                        || body.content.starts_with("hg_e2ee_file:v2:")
                    {
                        "Tin nhắn được mã hóa đầu cuối".to_string()
                    } else {
                        body.content.chars().take(90).collect::<String>()
                    };
                    let push_title = if chat.chat_type == "direct" {
                        format!("HG CHAT - {}", ctx.user.display_name)
                    } else {
                        format!("HG CHAT - {}", chat.title)
                    };
                    let push_body = if chat.chat_type == "direct" {
                        preview
                    } else {
                        format!("{}: {}", ctx.user.display_name, preview)
                    };
                    let payload = serde_json::json!({
                        "title": push_title,
                        "body": push_body,
                        "chatId": chat_id,
                        "tag": format!("hgchat-{}", chat_id),
                        "kind": "message",
                        "badgeCount": 1
                    });
                    for row in others {
                        if let Some(uid) = row.get("user_id").and_then(|v| v.as_str()) {
                            let _ = crate::push::send_push_to_user(env, uid, &payload).await;
                        }
                    }
                }
            }

            return json_ok(&serde_json::json!({ "ok": true, "message": saved }), origin);
        }
    }

    if let Some(rest) = path.strip_prefix("/api/messages/") {
        let segs: Vec<&str> = rest.split('/').collect();
        let msg_id = segs[0];
        if segs.len() == 1 && method == Method::Put {
            let Ok(body) = req.json::<EditMessageBody>().await else {
                return json_err(400, "Noi dung chinh sua loi", origin);
            };
            let trimmed = body.content.trim();
            if trimmed.is_empty() {
                return json_err(400, "Tin nhan khong duoc de trong", origin);
            }
            if let Err(reason) = validate_message_security(trimmed) {
                return json_err(400, &reason, origin);
            }
            db.prepare("UPDATE messages SET content = ?1, edited_at = ?2 WHERE id = ?3 AND sender_id = ?4")
                .bind(&[
                    JsValue::from_str(trimmed),
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(msg_id),
                    JsValue::from_str(&ctx.user.id),
                ])?
                .run()
                .await?;
            let updated = db
                .prepare("SELECT * FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(msg_id)])?
                .first::<MessageRow>(None)
                .await?;
            return json_ok(&serde_json::json!({ "ok": true, "message": updated }), origin);
        }
        if segs.len() == 2 && segs[1] == "pin" && method == Method::Post {
            if let Some(m) = db
                .prepare("SELECT * FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(msg_id)])?
                .first::<MessageRow>(None)
                .await?
            {
                let is_member = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
                    .bind(&[JsValue::from_str(&m.chat_id), JsValue::from_str(&ctx.user.id)])?
                    .first::<Value>(None)
                    .await?
                    .is_some();
                if !is_member {
                    return json_err(403, "Ban khong thuoc cuoc tro chuyen nay", origin);
                }
                let next_pin = if m.is_pinned == 0 { 1 } else { 0 };
                db.prepare("UPDATE messages SET is_pinned = ?1 WHERE id = ?2")
                    .bind(&[JsValue::from_f64(next_pin as f64), JsValue::from_str(msg_id)])?
                    .run()
                    .await?;
                return json_ok(&serde_json::json!({ "ok": true, "is_pinned": next_pin }), origin);
            }
        }
        if segs.len() == 2 && segs[1] == "react" && method == Method::Post {
            let Ok(body) = req.json::<ReactBody>().await else {
                return json_err(400, "Emoji loi", origin);
            };
            if let Some(m) = db
                .prepare("SELECT * FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(msg_id)])?
                .first::<MessageRow>(None)
                .await?
            {
                let is_member = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
                    .bind(&[JsValue::from_str(&m.chat_id), JsValue::from_str(&ctx.user.id)])?
                    .first::<Value>(None)
                    .await?
                    .is_some();
                if !is_member {
                    return json_err(403, "Ban khong thuoc cuoc tro chuyen nay", origin);
                }
                let emoji_clean = body.emoji.trim();
                if emoji_clean.is_empty() || emoji_clean.chars().count() > 16 {
                    return json_err(400, "Bieu tuong cam xuc khong hop le", origin);
                }
                let mut map: serde_json::Map<String, Value> =
                    serde_json::from_str(&m.reactions_json).unwrap_or_default();
                if !map.contains_key(emoji_clean) && map.len() >= 20 {
                    return json_err(400, "Da dat gioi han bieu cam cho tin nhan nay", origin);
                }
                let count = map.get(emoji_clean).and_then(|v| v.as_i64()).unwrap_or(0) + 1;
                map.insert(emoji_clean.to_string(), Value::Number(count.into()));
                let updated_json = Value::Object(map).to_string();
                db.prepare("UPDATE messages SET reactions_json = ?1 WHERE id = ?2")
                    .bind(&[JsValue::from_str(&updated_json), JsValue::from_str(msg_id)])?
                    .run()
                    .await?;
                return json_ok(&serde_json::json!({ "ok": true, "reactions_json": updated_json }), origin);
            }
        }
        if segs.len() == 1 && method == Method::Delete {
            let Some(target_msg) = db
                .prepare("SELECT * FROM messages WHERE id = ?1 AND sender_id = ?2")
                .bind(&[JsValue::from_str(msg_id), JsValue::from_str(&ctx.user.id)])?
                .first::<MessageRow>(None)
                .await?
            else {
                return json_err(404, "Khong tim thay tin nhan hoac khong co quyen thu hoi", origin);
            };
            if !target_msg.media_key.is_empty() {
                if let Ok(bucket) = env.bucket("MEDIA_BUCKET") {
                    let _ = bucket.delete(&target_msg.media_key).await;
                }
                let _ = db
                    .prepare("DELETE FROM media_files WHERE media_key = ?1")
                    .bind(&[JsValue::from_str(&target_msg.media_key)])?
                    .run()
                    .await;
            }
            db.prepare("UPDATE messages SET msg_type = 'revoked', content = 'Tin nhắn đã được thu hồi', media_key = '', edited_at = ?1 WHERE id = ?2 AND sender_id = ?3")
                .bind(&[
                    JsValue::from_f64(now as f64),
                    JsValue::from_str(msg_id),
                    JsValue::from_str(&ctx.user.id),
                ])?
                .run()
                .await?;
            let revoked_row = db
                .prepare("SELECT * FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(msg_id)])?
                .first::<MessageRow>(None)
                .await?;
            return json_ok(&serde_json::json!({ "ok": true, "revoked": true, "message": revoked_row }), origin);
        }
    }

    if method == Method::Post && path == "/api/media/multipart/init" {
        let Ok(body) = req.json::<MultipartInitBody>().await else {
            return json_err(400, "Du lieu khoi tao multipart khong hop le", origin);
        };
        if body.size_bytes <= 0 || body.size_bytes > 524_288_000 {
            return json_err(400, "Dung luong file phai tu 1B den 500MB", origin);
        }
        if let Err(reason) = validate_upload_security(&body.file_name, &body.mime_type) {
            return json_err(400, &reason, origin);
        }
        let role_opt = db
            .prepare("SELECT role FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(&body.chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("role").and_then(|r| r.as_str()).map(|s| s.to_string()));
        let Some(role) = role_opt else {
            return json_err(403, "Ban khong co quyen gui file vao phong nay", origin);
        };
        let chat = db
            .prepare("SELECT * FROM chats WHERE id = ?1")
            .bind(&[JsValue::from_str(&body.chat_id)])?
            .first::<ChatRow>(None)
            .await?
            .ok_or_else(|| Error::RustError("Khong tim thay phong chat".into()))?;
        if chat.chat_type == "channel" && role != "owner" && role != "admin" {
            return json_err(403, "Chi Admin kenh moi duoc gui tep", origin);
        }

        let is_enc = body.file_name.trim().to_ascii_lowercase().ends_with(".enc");
        let safe_name = sanitize_file_name(&body.file_name);
        let stored_name = if is_enc { "encrypted.enc".to_string() } else { body.file_name.clone() };
        let mime_clean = if is_enc || body.mime_type.trim().is_empty() {
            "application/octet-stream"
        } else {
            body.mime_type.trim()
        };
        let media_key = format!("chats/{}/{}_{}", body.chat_id, gen_id("obj"), safe_name);
        let eff_days = sanitize_retention(chat.retention_days);
        let expires_at = now + eff_days * 86_400_000;

        let init_url = match presign_r2_multipart_init(env, &media_key, 600) {
            Ok(u) => u,
            Err(e) => return json_err(500, &e, origin),
        };

        let hdrs = Headers::new();
        let _ = hdrs.set("Content-Type", mime_clean);
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_headers(hdrs);
        let r2_req = Request::new_with_init(&init_url, &init)?;
        let mut r2_resp = Fetch::Request(r2_req).send().await?;
        let status = r2_resp.status_code();
        let xml_txt = r2_resp.text().await.unwrap_or_default();
        if !(200..300).contains(&status) {
            return json_err(502, "Khong the khoi tao phien tai len R2 Multipart", origin);
        }
        let Some(upload_id) = extract_xml_tag(&xml_txt, "UploadId") else {
            return json_err(502, "Phan hoi R2 thieu UploadId", origin);
        };

        let part_size: i64 = 6_291_456;
        let total_parts = ((body.size_bytes + part_size - 1) / part_size) as u32;

        db.prepare("INSERT INTO media_files (media_key, chat_id, uploader_id, file_name, mime_type, size_bytes, is_attached, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)")
            .bind(&[
                JsValue::from_str(&media_key),
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&stored_name),
                JsValue::from_str(mime_clean),
                JsValue::from_f64(body.size_bytes as f64),
                JsValue::from_f64(expires_at as f64),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;

        return json_ok(
            &serde_json::json!({
                "ok": true,
                "upload_id": upload_id,
                "media_key": media_key,
                "part_size": part_size,
                "total_parts": total_parts,
                "expires_at": expires_at
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/media/multipart/sign-parts" {
        let Ok(body) = req.json::<MultipartSignPartsBody>().await else {
            return json_err(400, "Du lieu cap chu ky phan doan khong hop le", origin);
        };
        if body.upload_id.trim().is_empty()
            || body.part_numbers.is_empty()
            || body.part_numbers.len() > 10
        {
            return json_err(400, "So luong phan doan moi lo phai tu 1 den 10", origin);
        }
        let owner_opt = db
            .prepare("SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1")
            .bind(&[JsValue::from_str(&body.media_key)])?
            .first::<MultipartOwnerRow>(None)
            .await?;
        let Some(owner) = owner_opt else {
            return json_err(404, "Khong tim thay phien tai tep", origin);
        };
        if owner.uploader_id != ctx.user.id || owner.is_attached != 0 {
            return json_err(403, "Khong co quyen ky phan doan cho tep nay", origin);
        }

        let mut urls = serde_json::Map::new();
        for &part_num in &body.part_numbers {
            if part_num == 0 || part_num > 10_000 {
                return json_err(400, "Chi so part_number khong hop le (1..10000)", origin);
            }
            let signed = match presign_r2_multipart_part(
                env,
                &body.media_key,
                body.upload_id.trim(),
                part_num,
                900,
            ) {
                Ok(u) => u,
                Err(e) => return json_err(500, &e, origin),
            };
            urls.insert(part_num.to_string(), serde_json::Value::String(signed));
        }

        return json_ok(&serde_json::json!({ "ok": true, "urls": urls }), origin);
    }

    if method == Method::Post && path == "/api/media/multipart/complete" {
        let Ok(mut body) = req.json::<MultipartCompleteBody>().await else {
            return json_err(400, "Du lieu hoan tat multipart khong hop le", origin);
        };
        if body.upload_id.trim().is_empty() || body.parts.is_empty() {
            return json_err(400, "Thieu danh sach phan doan ETag", origin);
        }
        let owner_opt = db
            .prepare("SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1")
            .bind(&[JsValue::from_str(&body.media_key)])?
            .first::<MultipartOwnerRow>(None)
            .await?;
        let Some(owner) = owner_opt else {
            return json_err(404, "Khong tim thay phien tai tep", origin);
        };
        if owner.uploader_id != ctx.user.id {
            return json_err(403, "Khong co quyen hoan tat tep nay", origin);
        }

        body.parts.sort_by_key(|p| p.part_number);
        let mut xml_parts = String::from("<CompleteMultipartUpload>");
        for p in &body.parts {
            let clean_etag = p.etag.trim().trim_matches('"');
            if clean_etag.is_empty() {
                return json_err(400, "ETag phan doan khong hop le", origin);
            }
            xml_parts.push_str(&format!(
                "<Part><PartNumber>{}</PartNumber><ETag>&quot;{}&quot;</ETag></Part>",
                p.part_number,
                escape_xml(clean_etag)
            ));
        }
        xml_parts.push_str("</CompleteMultipartUpload>");

        let complete_url = match presign_r2_multipart_complete(
            env,
            &body.media_key,
            body.upload_id.trim(),
            600,
        ) {
            Ok(u) => u,
            Err(e) => return json_err(500, &e, origin),
        };

        let hdrs = Headers::new();
        let _ = hdrs.set("Content-Type", "application/xml");
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(hdrs)
            .with_body(Some(JsValue::from_str(&xml_parts)));
        let r2_req = Request::new_with_init(&complete_url, &init)?;
        let mut r2_resp = Fetch::Request(r2_req).send().await?;
        let status = r2_resp.status_code();
        let xml_txt = r2_resp.text().await.unwrap_or_default();
        if !(200..300).contains(&status) || xml_txt.contains("<Error>") {
            return json_err(502, "Ghep tep tren R2 that bai", origin);
        }

        let retention_days = db
            .prepare("SELECT retention_days FROM chats WHERE id = ?1")
            .bind(&[JsValue::from_str(&owner.chat_id)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("retention_days").and_then(|d| d.as_i64()))
            .unwrap_or(29);
        let eff_days = sanitize_retention(retention_days);
        let expires_at = now + eff_days * 86_400_000;

        db.prepare("UPDATE media_files SET expires_at = ?1 WHERE media_key = ?2")
            .bind(&[
                JsValue::from_f64(expires_at as f64),
                JsValue::from_str(&body.media_key),
            ])?
            .run()
            .await?;

        return json_ok(
            &serde_json::json!({
                "ok": true,
                "media_key": body.media_key,
                "expires_at": expires_at
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/media/multipart/abort" {
        let Ok(body) = req.json::<MultipartAbortBody>().await else {
            return json_err(400, "Du lieu huy multipart khong hop le", origin);
        };
        let owner_opt = db
            .prepare("SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1")
            .bind(&[JsValue::from_str(&body.media_key)])?
            .first::<MultipartOwnerRow>(None)
            .await?;
        if let Some(owner) = owner_opt {
            if owner.uploader_id == ctx.user.id && owner.is_attached == 0 {
                if let Ok(abort_url) =
                    presign_r2_multipart_abort(env, &body.media_key, body.upload_id.trim(), 300)
                {
                    let mut init = RequestInit::new();
                    init.with_method(Method::Delete);
                    if let Ok(r2_req) = Request::new_with_init(&abort_url, &init) {
                        let _ = Fetch::Request(r2_req).send().await;
                    }
                }
                let _ = db
                    .prepare("DELETE FROM media_files WHERE media_key = ?1 AND is_attached = 0")
                    .bind(&[JsValue::from_str(&body.media_key)])?
                    .run()
                    .await;
            }
        }
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/media/presign-upload" {
        let Ok(body) = req.json::<PresignUploadBody>().await else {
            return json_err(400, "Du lieu yeu cau tai file khong hop le", origin);
        };
        if body.size_bytes <= 0 || body.size_bytes > 26_214_400 {
            return json_err(400, "Dung luong file phai nho hon 25MB", origin);
        }
        if let Err(reason) = validate_upload_security(&body.file_name, &body.mime_type) {
            return json_err(400, &reason, origin);
        }
        let role_opt = db
            .prepare("SELECT role FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(&body.chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("role").and_then(|r| r.as_str()).map(|s| s.to_string()));
        let Some(role) = role_opt else {
            return json_err(403, "Ban khong co quyen gui file vao phong nay", origin);
        };
        let chat = db
            .prepare("SELECT * FROM chats WHERE id = ?1")
            .bind(&[JsValue::from_str(&body.chat_id)])?
            .first::<ChatRow>(None)
            .await?
            .ok_or_else(|| Error::RustError("Khong tim thay phong chat".into()))?;
        if chat.chat_type == "channel" && role != "owner" && role != "admin" {
            return json_err(403, "Chi Admin kenh moi duoc gui tep", origin);
        }

        let is_enc = body.file_name.trim().to_ascii_lowercase().ends_with(".enc");
        let safe_name = sanitize_file_name(&body.file_name);
        let stored_name = if is_enc { "encrypted.enc".to_string() } else { body.file_name.clone() };
        let stored_mime = if is_enc || body.mime_type.trim().is_empty() {
            "application/octet-stream".to_string()
        } else {
            body.mime_type.clone()
        };
        let media_key = format!("chats/{}/{}_{}", body.chat_id, gen_id("obj"), safe_name);
        let eff_days = sanitize_retention(chat.retention_days);
        let expires_at = now + eff_days * 86_400_000;

        let upload_url = match build_r2_presigned_url(env, "PUT", &media_key, 300) {
            Ok(u) => u,
            Err(e) => return json_err(500, &e, origin),
        };

        db.prepare("INSERT INTO media_files (media_key, chat_id, uploader_id, file_name, mime_type, size_bytes, is_attached, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)")
            .bind(&[
                JsValue::from_str(&media_key),
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&stored_name),
                JsValue::from_str(&stored_mime),
                JsValue::from_f64(body.size_bytes as f64),
                JsValue::from_f64(expires_at as f64),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;

        return json_ok(
            &serde_json::json!({
                "ok": true,
                "upload_url": upload_url,
                "media_key": media_key,
                "expires_at": expires_at
            }),
            origin,
        );
    }

    if method == Method::Get && path == "/api/media/presign-view" {
        let url = req.url()?;
        let key = url
            .query_pairs()
            .find(|(k, _)| k == "key")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
        if key.is_empty() {
            return json_err(400, "Thieu khoa tep media", origin);
        }
        let meta = db
            .prepare("SELECT media_key, chat_id, file_name, mime_type, size_bytes, expires_at FROM media_files WHERE media_key = ?1")
            .bind(&[JsValue::from_str(&key)])?
            .first::<MediaMetaRow>(None)
            .await?;
        let Some(m) = meta else {
            return json_err(404, "Tep khong ton tai hoac da bi tu huy", origin);
        };
        if m.expires_at > 0 && m.expires_at <= now {
            return json_err(410, "Tep dinh kem da het han luu tru", origin);
        }
        let is_member = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(&m.chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Khong co quyen truy cap tep rieng tu nay", origin);
        }
        if let Err(reason) = validate_upload_security(&m.file_name, &m.mime_type) {
            return json_err(403, &reason, origin);
        }

        let view_url = match build_r2_presigned_url(env, "GET", &m.media_key, 900) {
            Ok(u) => u,
            Err(e) => return json_err(500, &e, origin),
        };
        return json_ok(
            &serde_json::json!({
                "ok": true,
                "view_url": view_url,
                "file_name": m.file_name,
                "mime_type": m.mime_type,
                "size_bytes": m.size_bytes
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/calls/ice-servers" {
        if !check_rate_limit(&format!("turn:{}", ctx.user.id), 12, 60_000) {
            return json_err(429, "Yeu cau may chu cuoc goi qua nhanh, vui long cho giay lat", origin);
        }
        if let (Ok(turn_id), Ok(turn_token)) = (env.secret("TURN_KEY_ID"), env.secret("TURN_API_TOKEN")) {
            let cf_url = format!(
                "https://rtc.live.cloudflare.com/v1/turn/keys/{}/credentials/generate-ice-servers",
                turn_id
            );
            let headers = Headers::new();
            headers.set("Authorization", &format!("Bearer {}", turn_token))?;
            headers.set("Content-Type", "application/json")?;
            let mut init = RequestInit::new();
            init.with_method(Method::Post)
                .with_headers(headers)
                .with_body(Some(JsValue::from_str(r#"{"ttl":3600}"#)));
            if let Ok(cf_req) = Request::new_with_init(&cf_url, &init) {
                if let Ok(mut cf_resp) = Fetch::Request(cf_req).send().await {
                    if (200..300).contains(&cf_resp.status_code()) {
                        if let Ok(turn_json) = cf_resp.json::<Value>().await {
                            let mut servers: Vec<Value> = Vec::new();
                            if let Some(raw) = turn_json.get("iceServers") {
                                if let Some(arr) = raw.as_array() {
                                    servers.extend(arr.clone());
                                } else if raw.is_object() {
                                    servers.push(raw.clone());
                                }
                            }
                            if !servers.is_empty() {
                                servers.retain(|s| !s.to_string().contains("google.com"));
                                servers.insert(0, serde_json::json!({ "urls": "stun:stun.cloudflare.com:3478" }));
                                return json_ok(&serde_json::json!({ "ok": true, "rtc": { "iceServers": servers } }), origin);
                            }
                        }
                    }
                }
            }
        }
        return json_ok(
            &serde_json::json!({
                "ok": true,
                "rtc": {
                    "iceServers": [
                        { "urls": "stun:stun.cloudflare.com:3478" }
                    ]
                }
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/safety/block" {
        let Ok(body) = req.json::<SafetyBody>().await else {
            return json_err(400, "Du lieu bao cao loi", origin);
        };
        let target_uid = body.target_user_id.unwrap_or_default();
        let id = gen_id("saf");
        db.prepare("INSERT INTO blocks_reports (id, reporter_id, target_user_id, target_msg_id, kind, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .bind(&[
                JsValue::from_str(&id),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&target_uid),
                JsValue::from_str(&body.target_msg_id.unwrap_or_default()),
                JsValue::from_str(&body.kind),
                JsValue::from_str(&body.reason.unwrap_or_default()),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;
        if body.kind == "block" && !target_uid.is_empty() {
            let _ = db
                .prepare("DELETE FROM contacts WHERE (owner_id = ?1 AND contact_user_id = ?2) OR (owner_id = ?2 AND contact_user_id = ?1)")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_uid)])?
                .run()
                .await;
        }
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Get && path == "/api/contacts" {
        let accepted_rows = db
            .prepare("SELECT u.id AS user_id, u.username, u.display_name, u.avatar_url, u.bio, c.nickname, u.last_seen, c.status FROM contacts c INNER JOIN users u ON c.contact_user_id = u.id WHERE c.owner_id = ?1 AND c.status = 'accepted' ORDER BY u.display_name ASC")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<ContactRow>()?;

        let incoming_rows = db
            .prepare("SELECT u.id AS user_id, u.username, u.display_name, u.avatar_url, u.bio, c.nickname, u.last_seen, c.status FROM contacts c INNER JOIN users u ON c.owner_id = u.id WHERE c.contact_user_id = ?1 AND c.status = 'pending' ORDER BY c.created_at DESC")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<ContactRow>()?;

        let outgoing_rows = db
            .prepare("SELECT u.id AS user_id, u.username, u.display_name, u.avatar_url, u.bio, c.nickname, u.last_seen, c.status FROM contacts c INNER JOIN users u ON c.contact_user_id = u.id WHERE c.owner_id = ?1 AND c.status = 'pending' ORDER BY c.created_at DESC")
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<ContactRow>()?;

        let map_row = |r: ContactRow| {
            let online = r.last_seen > (now - 120_000);
            serde_json::json!({
                "user_id": r.user_id,
                "username": r.username,
                "display_name": r.display_name,
                "avatar_url": r.avatar_url,
                "bio": r.bio,
                "nickname": r.nickname,
                "last_seen": r.last_seen,
                "online": online,
                "status": r.status
            })
        };

        let contacts: Vec<Value> = accepted_rows.into_iter().map(map_row).collect();
        let incoming_requests: Vec<Value> = incoming_rows.into_iter().map(map_row).collect();
        let outgoing_requests: Vec<Value> = outgoing_rows.into_iter().map(map_row).collect();

        return json_ok(
            &serde_json::json!({
                "ok": true,
                "contacts": contacts,
                "incoming_requests": incoming_requests,
                "outgoing_requests": outgoing_requests
            }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/contacts" {
        let Ok(body) = req.json::<SaveContactBody>().await else {
            return json_err(400, "Du lieu danh ba khong hop le", origin);
        };
        let raw_target = body.contact_user_id.trim();
        if raw_target.is_empty() {
            return json_err(400, "Vui long nhap @username hoac ID nguoi dung", origin);
        }
        let clean_handle = raw_target.trim_start_matches('@').trim().to_lowercase();
        let resolved_target = db
            .prepare("SELECT id FROM users WHERE is_disabled = 0 AND (id = ?1 OR LOWER(REPLACE(username, '@', '')) = ?2 OR LOWER(email) = ?2) LIMIT 1")
            .bind(&[JsValue::from_str(raw_target), JsValue::from_str(&clean_handle)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("id").and_then(|s| s.as_str()).map(|s| s.to_string()));

        let Some(target_user_id) = resolved_target else {
            return json_err(404, "Khong tim thay nguoi dung voi @username hoac ID nay", origin);
        };
        if target_user_id == ctx.user.id {
            return json_err(400, "Khong the tu ket ban voi chinh minh", origin);
        }
        if is_blocked_between(&db, &ctx.user.id, &target_user_id).await? {
            return json_err(403, "Khong the gui loi moi do da chan lien he", origin);
        }

        let already_friend = db
            .prepare("SELECT status FROM contacts WHERE ((owner_id = ?1 AND contact_user_id = ?2) OR (owner_id = ?2 AND contact_user_id = ?1)) AND status = 'accepted' LIMIT 1")
            .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_user_id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if already_friend {
            for (a, b) in [(&ctx.user.id, &target_user_id), (&target_user_id, &ctx.user.id)] {
                let _ = db
                    .prepare("INSERT OR REPLACE INTO contacts (owner_id, contact_user_id, nickname, status, created_at) VALUES (?1, ?2, '', 'accepted', ?3)")
                    .bind(&[JsValue::from_str(a), JsValue::from_str(b), JsValue::from_f64(now as f64)])?
                    .run()
                    .await;
            }
            return json_ok(&serde_json::json!({ "ok": true, "status": "accepted" }), origin);
        }

        let reverse_pending = db
            .prepare("SELECT status FROM contacts WHERE owner_id = ?1 AND contact_user_id = ?2 LIMIT 1")
            .bind(&[JsValue::from_str(&target_user_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if reverse_pending {
            db.prepare("UPDATE contacts SET status = 'accepted' WHERE owner_id = ?1 AND contact_user_id = ?2")
                .bind(&[JsValue::from_str(&target_user_id), JsValue::from_str(&ctx.user.id)])?
                .run()
                .await?;
            db.prepare("INSERT OR REPLACE INTO contacts (owner_id, contact_user_id, nickname, status, created_at) VALUES (?1, ?2, '', 'accepted', ?3)")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_user_id), JsValue::from_f64(now as f64)])?
                .run()
                .await?;
            let chat = ensure_direct_chat(&db, &ctx.user.id, &target_user_id, 29, now).await?;
            let inbox_msg = serde_json::json!({
                "type": "inbox_event",
                "event": "friend_accepted",
                "sender_id": ctx.user.id,
                "sender_name": ctx.user.display_name,
                "chat_id": chat.id,
                "ts": now
            })
            .to_string();
            crate::notify_user_inbox(env, &target_user_id, &inbox_msg).await;
            let _ = crate::push::send_push_to_user(
                env,
                &target_user_id,
                &serde_json::json!({
                    "title": "HG CHAT - Đã kết bạn",
                    "body": format!("{} đã đồng ý lời mời kết bạn của bạn", ctx.user.display_name),
                    "chatId": chat.id,
                    "kind": "friend_accepted",
                    "tag": format!("hgfriend-ok-{}", ctx.user.id),
                    "badgeCount": 1
                }),
            )
            .await;
            return json_ok(&serde_json::json!({ "ok": true, "status": "accepted", "chat": chat }), origin);
        }

        let nick = body.nickname.unwrap_or_default().trim().to_string();
        db.prepare("INSERT OR REPLACE INTO contacts (owner_id, contact_user_id, nickname, status, created_at) VALUES (?1, ?2, ?3, 'pending', ?4)")
            .bind(&[
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&target_user_id),
                JsValue::from_str(&nick),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;

        let inbox_msg = serde_json::json!({
            "type": "inbox_event",
            "event": "friend_request",
            "sender_id": ctx.user.id,
            "sender_name": ctx.user.display_name,
            "ts": now
        })
        .to_string();
        crate::notify_user_inbox(env, &target_user_id, &inbox_msg).await;

        let _ = crate::push::send_push_to_user(
            env,
            &target_user_id,
            &serde_json::json!({
                "title": "HG CHAT - Lời mời kết bạn",
                "body": format!("{} ({}) muốn kết bạn với bạn", ctx.user.display_name, ctx.user.username),
                "kind": "friend_request",
                "tag": format!("hgfriend-{}", ctx.user.id),
                "badgeCount": 1
            }),
        )
        .await;

        return json_ok(&serde_json::json!({ "ok": true, "status": "pending" }), origin);
    }

    if method == Method::Post && path == "/api/contacts/accept" {
        let Ok(body) = req.json::<AcceptContactBody>().await else {
            return json_err(400, "Du lieu xac nhan ket ban loi", origin);
        };
        let pending = db
            .prepare("SELECT status FROM contacts WHERE owner_id = ?1 AND contact_user_id = ?2 LIMIT 1")
            .bind(&[JsValue::from_str(&body.requester_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !pending {
            return json_err(404, "Loi moi ket ban khong ton tai hoac da duoc xu ly", origin);
        }

        db.prepare("UPDATE contacts SET status = 'accepted' WHERE owner_id = ?1 AND contact_user_id = ?2")
            .bind(&[JsValue::from_str(&body.requester_id), JsValue::from_str(&ctx.user.id)])?
            .run()
            .await?;
        db.prepare("INSERT OR REPLACE INTO contacts (owner_id, contact_user_id, nickname, status, created_at) VALUES (?1, ?2, '', 'accepted', ?3)")
            .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&body.requester_id), JsValue::from_f64(now as f64)])?
            .run()
            .await?;

        let chat = ensure_direct_chat(&db, &ctx.user.id, &body.requester_id, 29, now).await?;

        let inbox_msg = serde_json::json!({
            "type": "inbox_event",
            "event": "friend_accepted",
            "sender_id": ctx.user.id,
            "sender_name": ctx.user.display_name,
            "chat_id": chat.id,
            "ts": now
        })
        .to_string();
        crate::notify_user_inbox(env, &body.requester_id, &inbox_msg).await;

        let _ = crate::push::send_push_to_user(
            env,
            &body.requester_id,
            &serde_json::json!({
                "title": "HG CHAT - Đã kết bạn",
                "body": format!("{} đã đồng ý lời mời kết bạn của bạn", ctx.user.display_name),
                "chatId": chat.id,
                "kind": "friend_accepted",
                "tag": format!("hgfriend-ok-{}", ctx.user.id),
                "badgeCount": 1
            }),
        )
        .await;

        return json_ok(&serde_json::json!({ "ok": true, "chat": chat }), origin);
    }

    if let Some(target_id) = path.strip_prefix("/api/contacts/") {
        if method == Method::Delete && !target_id.is_empty() {
            db.prepare("DELETE FROM contacts WHERE (owner_id = ?1 AND contact_user_id = ?2) OR (owner_id = ?2 AND contact_user_id = ?1)")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(target_id)])?
                .run()
                .await?;
            let inbox_msg = serde_json::json!({
                "type": "inbox_event",
                "event": "friend_updated",
                "sender_id": ctx.user.id,
                "ts": now
            })
            .to_string();
            crate::notify_user_inbox(env, target_id, &inbox_msg).await;
            return json_ok(&serde_json::json!({ "ok": true }), origin);
        }
    }

    if method == Method::Get && path == "/api/push/vapid-key" {
        let pub_key = env
            .secret("VAPID_PUBLIC_KEY")
            .map(|s| s.to_string())
            .unwrap_or_default();
        if pub_key.is_empty() {
            return json_err(503, "Chua cau hinh VAPID_PUBLIC_KEY", origin);
        }
        return json_ok(&serde_json::json!({ "ok": true, "public_key": pub_key }), origin);
    }

    if method == Method::Post && path == "/api/push/subscribe" {
        let Ok(body) = req.json::<PushSubscribeBody>().await else {
            return json_err(400, "Thong tin dang ky thong bao loi", origin);
        };
        if !body.endpoint.starts_with("https://") && !body.endpoint.starts_with("fcm://") {
            return json_err(400, "Endpoint Push khong hop le", origin);
        }
        let sub_id = gen_id("psh");
        let dev_name = body.device_name.unwrap_or_else(|| "Browser".into());
        if body.endpoint.starts_with("fcm://") {
            db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?1 AND (endpoint LIKE 'fcm://%' OR endpoint LIKE 'https://fcm.googleapis.com/%')")
                .bind(&[JsValue::from_str(&ctx.user.id)])?
                .run()
                .await?;
        }
        db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1")
            .bind(&[JsValue::from_str(&body.endpoint)])?
            .run()
            .await?;
        db.prepare("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device_name, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .bind(&[
                JsValue::from_str(&sub_id),
                JsValue::from_str(&ctx.user.id),
                JsValue::from_str(&body.endpoint),
                JsValue::from_str(&body.p256dh),
                JsValue::from_str(&body.auth),
                JsValue::from_str(&dev_name),
                JsValue::from_f64(now as f64),
            ])?
            .run()
            .await?;
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/push/test" {
        let payload = serde_json::json!({
            "title": "HG CHAT - Thông báo hoạt động tốt",
            "body": "Bạn sẽ nhận được chuông cuộc gọi & tin nhắn ngay trên màn hình khóa!",
            "kind": "call",
            "chatId": "test-ring",
            "tag": "hgchat-test",
            "badgeCount": 1
        });
        let sent = crate::push::send_push_to_user(env, &ctx.user.id, &payload)
            .await
            .unwrap_or(0);
        return json_ok(&serde_json::json!({ "ok": true, "sent": sent }), origin);
    }

    if method == Method::Post && path == "/api/calls/ring" {
        let Ok(body) = req.json::<RingCallBody>().await else {
            return json_err(400, "Du lieu cuoc goi loi", origin);
        };
        let is_member = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2 LIMIT 1")
            .bind(&[JsValue::from_str(&body.chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Ban khong thuoc cuoc tro chuyen nay", origin);
        }
        let chat_type_str = db
            .prepare("SELECT chat_type FROM chats WHERE id = ?1 LIMIT 1")
            .bind(&[JsValue::from_str(&body.chat_id)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("chat_type").and_then(|t| t.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| "direct".to_string());
        let is_group_chat = chat_type_str != "direct";
        let is_video = body.video.unwrap_or(false);
        let is_missed = body.missed.unwrap_or(false);
        let is_declined = body.declined.unwrap_or(false);
        let is_busy = body.busy.unwrap_or(false);
        let is_ended = body.ended.unwrap_or(false);
        let reason_str = if is_busy { "busy" } else if is_declined { "declined" } else if is_missed { "missed" } else { "ended" };

        let mut is_new_call_record = true;
        let is_single_member_group_reject =
            is_group_chat && (is_busy || is_declined) && !is_missed && !is_ended;

        if (is_busy || is_declined || is_missed || is_ended) && !is_single_member_group_reject {
            let hangup_evt = serde_json::json!({
                "type": if is_busy { "webrtc_busy" } else { "webrtc_hangup" },
                "reason": reason_str,
                "chat_id": body.chat_id,
                "is_group": if is_group_chat { "1" } else { "0" },
                "call_id": body.call_id,
                "sender_id": ctx.user.id,
                "sender_name": ctx.user.display_name,
                "server_ts": now
            })
            .to_string();
            if let Ok(ns) = env.durable_object("CHAT_ROOM") {
                if let Ok(id) = ns.id_from_name(&body.chat_id) {
                    if let Ok(stub) = id.get_stub() {
                        let mut init = RequestInit::new();
                        init.with_method(Method::Post).with_body(Some(JsValue::from_str(&hangup_evt)));
                        if let Ok(b_req) = Request::new_with_init("https://internal/broadcast", &init) {
                            let _ = stub.fetch_with_request(b_req).await;
                        }
                    }
                }
            }

            let clean_cid = body
                .call_id
                .as_deref()
                .unwrap_or("")
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(48)
                .collect::<String>();
            let call_msg_id = if !clean_cid.is_empty() {
                format!("callmsg_{}", clean_cid)
            } else {
                gen_id("callmsg")
            };
            let exists_already = db
                .prepare("SELECT id FROM messages WHERE id = ?1")
                .bind(&[JsValue::from_str(&call_msg_id)])?
                .first::<Value>(None)
                .await?
                .is_some();
            is_new_call_record = !exists_already;
            if !exists_already {
                let ret_days = db
                    .prepare("SELECT retention_days FROM chats WHERE id = ?1")
                    .bind(&[JsValue::from_str(&body.chat_id)])?
                    .first::<Value>(None)
                    .await?
                    .and_then(|v| v.get("retention_days").and_then(|d| d.as_i64()))
                    .unwrap_or(29);
                let eff_days = sanitize_retention(ret_days);
                let expires_at = now + eff_days * 86_400_000;
                let dur_sec = body.duration_sec.unwrap_or(0);
                let call_content = serde_json::json!({
                    "status": reason_str,
                    "video": is_video,
                    "duration_sec": dur_sec
                })
                .to_string();
                let _ = db
                    .prepare("INSERT OR IGNORE INTO messages (id, chat_id, sender_id, reply_to_id, content, msg_type, media_key, expires_at, created_at) VALUES (?1, ?2, ?3, '', ?4, 'call', '', ?5, ?6)")
                    .bind(&[
                        JsValue::from_str(&call_msg_id),
                        JsValue::from_str(&body.chat_id),
                        JsValue::from_str(&ctx.user.id),
                        JsValue::from_str(&call_content),
                        JsValue::from_f64(expires_at as f64),
                        JsValue::from_f64(now as f64),
                    ])?
                    .run()
                    .await;
                if let Ok(Some(saved_call_msg)) = db
                    .prepare("SELECT * FROM messages WHERE id = ?1")
                    .bind(&[JsValue::from_str(&call_msg_id)])?
                    .first::<MessageRow>(None)
                    .await
                {
                    let ws_call_msg = serde_json::json!({
                        "type": "chat_message",
                        "message": saved_call_msg
                    })
                    .to_string();
                    if let Ok(ns) = env.durable_object("CHAT_ROOM") {
                        if let Ok(id) = ns.id_from_name(&body.chat_id) {
                            if let Ok(stub) = id.get_stub() {
                                let mut init = RequestInit::new();
                                init.with_method(Method::Post).with_body(Some(JsValue::from_str(&ws_call_msg)));
                                if let Ok(b_req) = Request::new_with_init("https://internal/broadcast", &init) {
                                    let _ = stub.fetch_with_request(b_req).await;
                                }
                            }
                        }
                    }
                }
            }
        }

        if let Ok(other_rows) = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id != ?2")
            .bind(&[JsValue::from_str(&body.chat_id), JsValue::from_str(&ctx.user.id)])?
            .all()
            .await
        {
            if let Ok(others) = other_rows.results::<Value>() {
                for row in others {
                    if let Some(uid) = row.get("user_id").and_then(|v| v.as_str()) {
                        if is_busy || is_declined || is_ended || is_missed {
                            let inbox_evt = serde_json::json!({
                                "type": "inbox_event",
                                "event": if is_busy { "call_busy" } else if is_declined { "call_declined" } else { "call_ended" },
                                "chat_id": body.chat_id,
                                "chat_type": chat_type_str,
                                "is_group": if is_group_chat { "1" } else { "0" },
                                "call_id": body.call_id,
                                "sender_id": ctx.user.id,
                                "sender_name": ctx.user.display_name,
                                "ts": now
                            })
                            .to_string();
                            crate::notify_user_inbox(env, uid, &inbox_evt).await;

                            if !is_single_member_group_reject {
                                let cancel_payload = serde_json::json!({
                                    "title": "HG CHAT",
                                    "body": "Cuộc gọi đã kết thúc",
                                    "chatId": body.chat_id,
                                    "callId": body.call_id,
                                    "chat_type": chat_type_str,
                                    "is_group": if is_group_chat { "1" } else { "0" },
                                    "tag": format!("hgcall-{}", body.chat_id),
                                    "kind": "call_ended",
                                    "video": is_video
                                });
                                let _ = crate::push::send_push_to_user(env, uid, &cancel_payload).await;
                            }
                        }
                        if is_missed && is_new_call_record {
                            let payload = serde_json::json!({
                                "title": format!("Cuộc gọi nhỡ - {}", ctx.user.display_name),
                                "body": if is_video { "Bạn có cuộc gọi Video nhỡ trên HG CHAT" } else { "Bạn có cuộc gọi Thoại nhỡ trên HG CHAT" },
                                "chatId": body.chat_id,
                                "callId": body.call_id,
                                "chat_type": chat_type_str,
                                "is_group": if is_group_chat { "1" } else { "0" },
                                "tag": format!("hgmissed-{}", body.chat_id),
                                "kind": "missed_call",
                                "video": is_video,
                                "badgeCount": 1
                            });
                            let _ = crate::push::send_push_to_user(env, uid, &payload).await;
                        } else if !is_busy && !is_declined && !is_ended && !is_missed {
                            if let Err(msg) = check_contact_policy(&db, &ctx.user.id, uid, true).await {
                                return json_err(403, &msg, origin);
                            }
                            let payload = serde_json::json!({
                                "title": format!("Cuộc gọi đến - {}", ctx.user.display_name),
                                "callerName": ctx.user.display_name,
                                "body": if is_video { "Đang gọi Video qua HG CHAT..." } else { "Đang gọi Thoại qua HG CHAT..." },
                                "chatId": body.chat_id,
                                "callId": body.call_id,
                                "chat_type": chat_type_str,
                                "is_group": if is_group_chat { "1" } else { "0" },
                                "tag": format!("hgcall-{}", body.chat_id),
                                "kind": "call",
                                "video": is_video,
                                "ts": now,
                                "badgeCount": 1
                            });
                            let _ = crate::push::send_push_to_user(env, uid, &payload).await;
                        }
                    }
                }
            }
        }
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }


#[derive(Deserialize)]
struct SfuSessionReq {
    chat_id: String,
    #[serde(default)]
    session_description: Option<Value>,
}

#[derive(Deserialize)]
struct SfuTracksReq {
    session_id: String,
    #[serde(default)]
    session_description: Option<Value>,
    tracks: Value,
}

#[derive(Deserialize)]
struct SfuRenegotiateReq {
    session_id: String,
    session_description: Value,
}


    if method == Method::Post && path == "/api/calls/sfu/session" {
        if !check_rate_limit(&format!("sfu_sess:{}", ctx.user.id), 30, 60_000) {
            return json_err(429, "Yeu cau SFU qua nhanh, vui long thu lai", origin);
        }
        let Ok(body) = req.json::<SfuSessionReq>().await else {
            return json_err(400, "Du lieu tao phien SFU khong hop le", origin);
        };
        let is_member = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(&body.chat_id), JsValue::from_str(&ctx.user.id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Ban khong thuoc phong goi nay", origin);
        }
        let (Ok(app_id_sec), Ok(app_token_sec)) = (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN")) else {
            return json_err(503, "Chua cau hinh CALLS_APP_ID / CALLS_APP_TOKEN", origin);
        };
        let app_id = app_id_sec.to_string();
        let app_token = app_token_sec.to_string();
        let url = format!("https://rtc.live.cloudflare.com/v1/apps/{}/sessions/new", app_id.trim());
        let payload_str = if let Some(desc) = body.session_description {
            serde_json::json!({ "sessionDescription": desc }).to_string()
        } else {
            "{}".to_string()
        };
        let hdrs = Headers::new();
        let _ = hdrs.set("Authorization", &format!("Bearer {}", app_token.trim()));
        let _ = hdrs.set("Content-Type", "application/json");
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(hdrs)
            .with_body(Some(JsValue::from_str(&payload_str)));
        let cf_req = Request::new_with_init(&url, &init)?;
        let mut cf_resp = Fetch::Request(cf_req).send().await?;
        let st = cf_resp.status_code();
        let txt = cf_resp.text().await.unwrap_or_default();
        if !(200..300).contains(&st) {
            return json_err(502, &format!("Loi tao phien SFU ({}): {}", st, txt), origin);
        }
        let parsed: Value = serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
        return json_ok(&parsed, origin);
    }

    if method == Method::Post && path == "/api/calls/sfu/tracks" {
        if !check_rate_limit(&format!("sfu_trk:{}", ctx.user.id), 90, 60_000) {
            return json_err(429, "Yeu cau luong SFU qua nhanh", origin);
        }
        let Ok(body) = req.json::<SfuTracksReq>().await else {
            return json_err(400, "Du lieu tracks SFU khong hop le", origin);
        };
        if body.session_id.trim().is_empty() {
            return json_err(400, "Thieu session_id SFU", origin);
        }
        let (Ok(app_id_sec), Ok(app_token_sec)) = (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN")) else {
            return json_err(503, "Chua cau hinh CALLS_APP_ID / CALLS_APP_TOKEN", origin);
        };
        let url = format!(
            "https://rtc.live.cloudflare.com/v1/apps/{}/sessions/{}/tracks/new",
            app_id_sec.to_string().trim(),
            body.session_id.trim()
        );
        let payload_str = if let Some(desc) = body.session_description {
            serde_json::json!({
                "sessionDescription": desc,
                "tracks": body.tracks
            })
            .to_string()
        } else {
            serde_json::json!({
                "tracks": body.tracks
            })
            .to_string()
        };
        let hdrs = Headers::new();
        let _ = hdrs.set("Authorization", &format!("Bearer {}", app_token_sec.to_string().trim()));
        let _ = hdrs.set("Content-Type", "application/json");
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(hdrs)
            .with_body(Some(JsValue::from_str(&payload_str)));
        let cf_req = Request::new_with_init(&url, &init)?;
        let mut cf_resp = Fetch::Request(cf_req).send().await?;
        let st = cf_resp.status_code();
        let txt = cf_resp.text().await.unwrap_or_default();
        if !(200..300).contains(&st) {
            return json_err(502, &format!("Loi dang ky tracks SFU ({}): {}", st, txt), origin);
        }
        let parsed: Value = serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
        return json_ok(&parsed, origin);
    }

    if method == Method::Put && path == "/api/calls/sfu/renegotiate" {
        let Ok(body) = req.json::<SfuRenegotiateReq>().await else {
            return json_err(400, "Du lieu renegotiate SFU khong hop le", origin);
        };
        if body.session_id.trim().is_empty() {
            return json_err(400, "Thieu session_id SFU", origin);
        }
        let (Ok(app_id_sec), Ok(app_token_sec)) = (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN")) else {
            return json_err(503, "Chua cau hinh CALLS_APP_ID / CALLS_APP_TOKEN", origin);
        };
        let url = format!(
            "https://rtc.live.cloudflare.com/v1/apps/{}/sessions/{}/renegotiate",
            app_id_sec.to_string().trim(),
            body.session_id.trim()
        );
        let payload_str = serde_json::json!({
            "sessionDescription": body.session_description
        })
        .to_string();
        let hdrs = Headers::new();
        let _ = hdrs.set("Authorization", &format!("Bearer {}", app_token_sec.to_string().trim()));
        let _ = hdrs.set("Content-Type", "application/json");
        let mut init = RequestInit::new();
        init.with_method(Method::Put)
            .with_headers(hdrs)
            .with_body(Some(JsValue::from_str(&payload_str)));
        let cf_req = Request::new_with_init(&url, &init)?;
        let mut cf_resp = Fetch::Request(cf_req).send().await?;
        let st = cf_resp.status_code();
        let txt = cf_resp.text().await.unwrap_or_default();
        if !(200..300).contains(&st) {
            return json_err(502, &format!("Loi renegotiate SFU ({}): {}", st, txt), origin);
        }
        let parsed: Value = serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
        return json_ok(&parsed, origin);
    }

    json_err(404, "Endpoint khong ton tai", origin)
}
