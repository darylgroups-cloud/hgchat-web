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
        let kind = if body.chat_type == "channel" {
            "channel"
        } else {
            "group"
        };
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
            "sender_device_id": ctx.raw_device_id,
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
            .and_then(|v| {
                v.get("role")
                    .and_then(|r| r.as_str())
                    .map(|s| s.to_string())
            });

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
                if let Some(p) = members.iter().find(|m| {
                    m.get("user_id").and_then(|v| v.as_str()) != Some(ctx.user.id.as_str())
                }) {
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
                    "sender_device_id": ctx.raw_device_id,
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
                return json_ok(
                    &serde_json::json!({
                        "ok": canonical_my_key.is_some(),
                        "pending_existing_key": canonical_my_key.is_none(),
                        "key": canonical_my_key,
                        "current_key_version": current_ver
                    }),
                    origin,
                );
            }

            let mut delivered_users: std::collections::HashSet<String> = std::collections::HashSet::new();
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
                if target_uid != ctx.user.id || target_dev != ctx.raw_device_id {
                    delivered_users.insert(target_uid.to_string());
                }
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
            } else if !delivered_users.is_empty() {
                let upd_msg = serde_json::json!({
                    "type": "e2ee_key_updated",
                    "chat_id": chat_id,
                    "sender_id": ctx.user.id,
                    "sender_device_id": ctx.raw_device_id,
                    "key_version": final_ver,
                    "ts": now
                })
                .to_string();
                for uid in delivered_users {
                    crate::notify_user_inbox(env, &uid, &upd_msg).await;
                }
            }
            return json_ok(
                &serde_json::json!({ "ok": true, "key": canonical_my_key, "current_key_version": final_ver }),
                origin,
            );
        }

        if segs.len() == 2 && segs[1] == "members" && method == Method::Get {
            let members = db
                .prepare("SELECT m.user_id, u.username, u.display_name, m.role, m.last_read_msg_id FROM chat_members m INNER JOIN users u ON m.user_id = u.id WHERE m.chat_id = ?1")
                .bind(&[JsValue::from_str(chat_id)])?
                .all()
                .await?
                .results::<ChatMemberInfo>()?;
            return json_ok(
                &serde_json::json!({ "ok": true, "members": members }),
                origin,
            );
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
            return json_ok(
                &serde_json::json!({ "ok": true, "cleared_at": now }),
                origin,
            );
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
                .and_then(|v| {
                    v.get("chat_type")
                        .and_then(|s| s.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_else(|| "direct".into());
            if chat_kind != "direct" && role != "owner" && role != "admin" {
                return json_err(
                    403,
                    "Chi quan tri vien moi duoc thay doi thoi gian tu huy",
                    origin,
                );
            }
            let Ok(body) = req.json::<RetentionBody>().await else {
                return json_err(400, "Du lieu retention loi", origin);
            };
            let days = sanitize_retention(body.retention_days);
            db.prepare("UPDATE chats SET retention_days = ?1 WHERE id = ?2")
                .bind(&[JsValue::from_f64(days as f64), JsValue::from_str(chat_id)])?
                .run()
                .await?;
            return json_ok(
                &serde_json::json!({ "ok": true, "retention_days": days }),
                origin,
            );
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
            if !check_global_rate_limit(&db, &format!("msg:{}", ctx.user.id), 60, 60_000).await {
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
                    if let Some(msg) = block_error_for_action(&db, &ctx.user.id, &peer, "gửi tin nhắn").await? {
                        return json_err(403, &msg, origin);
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
                            init.with_method(Method::Post)
                                .with_body(Some(JsValue::from_str(&ws_evt)));
                            if let Ok(b_req) =
                                Request::new_with_init("https://internal/broadcast", &init)
                            {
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
                    let payload = crate::push::build_message_push_payload(
                        chat_id,
                        &chat.chat_type,
                        &chat.title,
                        &ctx.user.display_name,
                        &msg_type,
                        &body.content,
                    );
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
            db.prepare(
                "UPDATE messages SET content = ?1, edited_at = ?2 WHERE id = ?3 AND sender_id = ?4",
            )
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
            return json_ok(
                &serde_json::json!({ "ok": true, "message": updated }),
                origin,
            );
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
                    .bind(&[
                        JsValue::from_str(&m.chat_id),
                        JsValue::from_str(&ctx.user.id),
                    ])?
                    .first::<Value>(None)
                    .await?
                    .is_some();
                if !is_member {
                    return json_err(403, "Ban khong thuoc cuoc tro chuyen nay", origin);
                }
                let next_pin = if m.is_pinned == 0 { 1 } else { 0 };
                db.prepare("UPDATE messages SET is_pinned = ?1 WHERE id = ?2")
                    .bind(&[
                        JsValue::from_f64(next_pin as f64),
                        JsValue::from_str(msg_id),
                    ])?
                    .run()
                    .await?;
                return json_ok(
                    &serde_json::json!({ "ok": true, "is_pinned": next_pin }),
                    origin,
                );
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
                    .bind(&[
                        JsValue::from_str(&m.chat_id),
                        JsValue::from_str(&ctx.user.id),
                    ])?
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
                return json_ok(
                    &serde_json::json!({ "ok": true, "reactions_json": updated_json }),
                    origin,
                );
            }
        }
        if segs.len() == 1 && method == Method::Delete {
            let Some(target_msg) = db
                .prepare("SELECT * FROM messages WHERE id = ?1 AND sender_id = ?2")
                .bind(&[JsValue::from_str(msg_id), JsValue::from_str(&ctx.user.id)])?
                .first::<MessageRow>(None)
                .await?
            else {
                return json_err(
                    404,
                    "Khong tim thay tin nhan hoac khong co quyen thu hoi",
                    origin,
                );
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
            return json_ok(
                &serde_json::json!({ "ok": true, "revoked": true, "message": revoked_row }),
                origin,
            );
        }
    }

    json_err(404, "Not found", origin)
}
