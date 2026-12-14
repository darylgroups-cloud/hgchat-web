#![allow(unused_imports, dead_code, unused_mut)]
use crate::middleware::security::{
    check_rate_limit, generate_totp_secret, json_err, json_ok, now_ms, validate_message_security,
    validate_upload_security, verify_totp_code,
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

#[derive(Deserialize)]
pub(super) struct Verify2FaBody {
    pub(super) code: String,
}

#[derive(Deserialize)]
pub(super) struct RevokeDeviceBody {
    pub(super) device_id: Option<String>,
    pub(super) all_others: Option<bool>,
}

#[derive(Deserialize)]
pub(super) struct UpdateSettingsBody {
    pub(super) display_name: Option<String>,
    pub(super) username: Option<String>,
    pub(super) bio: Option<String>,
    pub(super) avatar_url: Option<String>,
    pub(super) default_retention_days: Option<i64>,
    pub(super) who_can_message: Option<String>,
    pub(super) who_can_call: Option<String>,
    pub(super) hide_online_status: Option<i64>,
}

#[derive(Deserialize)]
pub(super) struct CreateChatBody {
    pub(super) chat_type: String,
    pub(super) title: Option<String>,
    pub(super) target_user_id: Option<String>,
    pub(super) member_ids: Option<Vec<String>>,
    pub(super) retention_days: Option<i64>,
}

#[derive(Deserialize)]
pub(super) struct JoinChatBody {
    pub(super) invite_code: String,
}

#[derive(Deserialize)]
pub(super) struct SendMessageBody {
    pub(super) content: String,
    pub(super) msg_type: Option<String>,
    pub(super) reply_to_id: Option<String>,
    pub(super) media_key: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct EditMessageBody {
    pub(super) content: String,
}

#[derive(Deserialize)]
pub(super) struct ReadReceiptBody {
    pub(super) last_read_msg_id: String,
}

#[derive(Deserialize)]
pub(super) struct ReactBody {
    pub(super) emoji: String,
}

#[derive(Deserialize)]
pub(super) struct RetentionBody {
    pub(super) retention_days: i64,
}

#[derive(Deserialize)]
pub(super) struct SafetyBody {
    pub(super) target_user_id: Option<String>,
    pub(super) target_msg_id: Option<String>,
    pub(super) kind: String,
    pub(super) reason: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct UnblockBody {
    pub(super) target_user_id: String,
}

#[derive(Deserialize)]
pub(super) struct PresignUploadBody {
    pub(super) chat_id: String,
    pub(super) file_name: String,
    pub(super) mime_type: String,
    pub(super) size_bytes: i64,
}

#[derive(Deserialize)]
pub(super) struct MultipartInitBody {
    pub(super) chat_id: String,
    pub(super) file_name: String,
    pub(super) mime_type: String,
    pub(super) size_bytes: i64,
}

#[derive(Deserialize)]
pub(super) struct MultipartSignPartsBody {
    pub(super) media_key: String,
    pub(super) upload_id: String,
    pub(super) part_numbers: Vec<u32>,
}

#[derive(Deserialize)]
pub(super) struct MultipartPartEtag {
    pub(super) part_number: u32,
    pub(super) etag: String,
}

#[derive(Deserialize)]
pub(super) struct MultipartCompleteBody {
    pub(super) media_key: String,
    pub(super) upload_id: String,
    pub(super) parts: Vec<MultipartPartEtag>,
}

#[derive(Deserialize)]
pub(super) struct MultipartAbortBody {
    pub(super) media_key: String,
    pub(super) upload_id: String,
}

#[derive(Deserialize)]
pub(super) struct MultipartOwnerRow {
    pub(super) chat_id: String,
    pub(super) uploader_id: String,
    pub(super) is_attached: i64,
}

#[derive(Debug, Deserialize)]
pub(super) struct UpsertIdentityKeyBody {
    pub(super) public_key: String,
    #[serde(default)]
    pub(super) device_id: Option<String>,
    #[serde(default)]
    pub(super) device_name: Option<String>,
    #[serde(default)]
    pub(super) encrypted_private_key: Option<String>,
    #[serde(default)]
    pub(super) key_salt: Option<String>,
    #[serde(default)]
    pub(super) key_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct UpsertKeyBackupBody {
    pub(super) encrypted_vault: String,
    pub(super) key_salt: String,
    #[serde(default)]
    pub(super) kdf: Option<String>,
    #[serde(default)]
    pub(super) vault_version: Option<i64>,
    #[serde(default)]
    pub(super) room_count: Option<i64>,
}

#[derive(Deserialize)]
pub(super) struct BatchPublicKeysBody {
    pub(super) user_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct RoomKeyEnvelopeItem {
    pub(super) user_id: String,
    #[serde(default)]
    pub(super) device_id: String,
    pub(super) encrypted_room_key: String,
    #[serde(default)]
    pub(super) key_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct UpsertRoomKeysBody {
    pub(super) envelopes: Vec<RoomKeyEnvelopeItem>,
    #[serde(default)]
    pub(super) key_version: Option<i64>,
    #[serde(default)]
    pub(super) rotate: Option<bool>,
}

pub(super) fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml[start..end].trim().to_string())
}

pub(super) fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[derive(Deserialize)]
pub(super) struct MediaMetaRow {
    pub(super) media_key: String,
    pub(super) chat_id: String,
    pub(super) file_name: String,
    pub(super) mime_type: String,
    pub(super) size_bytes: i64,
    pub(super) expires_at: i64,
}

pub(super) fn sanitize_file_name(name: &str) -> String {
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

pub(super) fn gen_id(prefix: &str) -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    format!("{}_{}", prefix, hex::encode(b))
}

pub(super) fn sanitize_retention(days: i64) -> i64 {
    match days {
        1 | 7 | 29 => days,
        _ => 29,
    }
}

#[allow(dead_code)]
pub(super) async fn is_blocked_between(
    db: &D1Database,
    user_a: &str,
    user_b: &str,
) -> Result<bool> {
    Ok(block_error_for_action(db, user_a, user_b, "thực hiện").await?.is_some())
}

pub(super) async fn block_error_for_action(
    db: &D1Database,
    sender_id: &str,
    target_id: &str,
    action: &str,
) -> Result<Option<String>> {
    let rows = db
        .prepare("SELECT reporter_id FROM blocks_reports WHERE kind = 'block' AND ((reporter_id = ?1 AND target_user_id = ?2) OR (reporter_id = ?2 AND target_user_id = ?1))")
        .bind(&[JsValue::from_str(sender_id), JsValue::from_str(target_id)])?
        .all()
        .await?
        .results::<Value>()?;
    if rows.is_empty() {
        return Ok(None);
    }
    let sender_blocked = rows
        .iter()
        .any(|r| r.get("reporter_id").and_then(|v| v.as_str()) == Some(sender_id));
    if sender_blocked {
        Ok(Some(format!(
            "Không thể {action} vì bạn đang chặn người dùng này. Hãy bỏ chặn trong Cài đặt → Bảo mật."
        )))
    } else {
        Ok(Some(format!(
            "Không thể {action} vì người dùng này đang chặn bạn."
        )))
    }
}

pub(super) async fn check_contact_policy(
    db: &D1Database,
    sender_id: &str,
    target_id: &str,
    is_call: bool,
) -> std::result::Result<(), String> {
    let act = if is_call { "gọi điện" } else { "nhắn tin" };
    if let Some(msg) = block_error_for_action(db, sender_id, target_id, act)
        .await
        .map_err(|e| e.to_string())?
    {
        return Err(msg);
    }
    let settings = db
        .prepare("SELECT * FROM user_settings WHERE user_id = ?1")
        .bind(&[JsValue::from_str(target_id)])
        .map_err(|e| e.to_string())?
        .first::<UserSettingsRow>(None)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(s) = settings {
        let rule = if is_call {
            &s.who_can_call
        } else {
            &s.who_can_message
        };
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
                return Err(
                    "Nguoi dung nay chi nhan tin nhan / cuoc goi tu ban be da ket ban".into(),
                );
            }
        }
    }
    Ok(())
}

pub(super) async fn ensure_direct_chat(
    db: &D1Database,
    user_a: &str,
    user_b: &str,
    retention_days: i64,
    now: i64,
) -> Result<ChatRow> {
    if user_a == user_b {
        return Err(worker::Error::RustError(
            "Cannot create direct chat with yourself".into(),
        ));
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

pub async fn handle_api(
    mut req: Request,
    env: &Env,
    ctx: &AuthContext,
    origin: &str,
) -> Result<Response> {
    let path = req.path();
    let method = req.method();
    let db = env.d1("DB")?;
    let now = now_ms();

    if path == "/api/session/claim" && method == Method::Post {
        return json_ok(
            &serde_json::json!({ "ok": true, "device_id": ctx.device_id }),
            origin,
        );
    }

    if !check_rate_limit(&format!("api:{}", ctx.user.id), 180, 60_000) {
        return json_err(
            429,
            "Ban thao tac qua nhanh, vui long thu lai sau it phut",
            origin,
        );
    }

    if ctx.requires_2fa && path != "/api/me" && path != "/api/2fa/verify" {
        return json_err(403, "Yeu cau xac thuc ma 2FA 6 so cho thiet bi moi", origin);
    }

    let _ = db
        .prepare("UPDATE users SET last_seen = ?1 WHERE id = ?2")
        .bind(&[
            JsValue::from_f64(now as f64),
            JsValue::from_str(&ctx.user.id),
        ])?
        .run()
        .await;

    if path.starts_with("/api/e2ee/")
        || path == "/api/me"
        || path.starts_with("/api/2fa/")
        || path.starts_with("/api/devices/")
        || path == "/api/settings"
        || path.starts_with("/api/profile/")
        || path.starts_with("/api/users/")
    {
        return super::api_account::handle(req, env, ctx, origin).await;
    }

    if path == "/api/chats" || path.starts_with("/api/chats/") || path.starts_with("/api/messages/")
    {
        return super::api_chats::handle(req, env, ctx, origin).await;
    }

    if path.starts_with("/api/media/") {
        return super::api_media::handle(req, env, ctx, origin).await;
    }

    if path.starts_with("/api/calls/")
        || path.starts_with("/api/safety/")
        || path == "/api/contacts"
        || path.starts_with("/api/contacts/")
        || path.starts_with("/api/push/")
    {
        return super::api_social_calls::handle(req, env, ctx, origin).await;
    }

    json_err(404, "Not found", origin)
}
