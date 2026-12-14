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

    if method == Method::Post && path == "/api/calls/ice-servers" {
        if !check_global_rate_limit(&db, &format!("turn:{}", ctx.user.id), 12, 60_000).await {
            return json_err(
                429,
                "Yeu cau may chu cuoc goi qua nhanh, vui long cho giay lat",
                origin,
            );
        }
        if let (Ok(turn_id), Ok(turn_token)) =
            (env.secret("TURN_KEY_ID"), env.secret("TURN_API_TOKEN"))
        {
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
                                servers.insert(
                                    0,
                                    serde_json::json!({ "urls": "stun:stun.cloudflare.com:3478" }),
                                );
                                return json_ok(
                                    &serde_json::json!({ "ok": true, "rtc": { "iceServers": servers } }),
                                    origin,
                                );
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

    if method == Method::Get && path == "/api/safety/blocks" {
        let rows = db
            .prepare(
                "SELECT b.target_user_id AS user_id, COALESCE(u.username, '') AS username, COALESCE(u.display_name, 'Nguoi dung') AS display_name, COALESCE(u.avatar_url, '') AS avatar_url, MAX(b.reason) AS reason, MAX(b.created_at) AS created_at FROM blocks_reports b LEFT JOIN users u ON u.id = b.target_user_id WHERE b.reporter_id = ?1 AND b.kind = 'block' AND b.target_user_id != '' GROUP BY b.target_user_id, u.username, u.display_name, u.avatar_url ORDER BY MAX(b.created_at) DESC",
            )
            .bind(&[JsValue::from_str(&ctx.user.id)])?
            .all()
            .await?
            .results::<Value>()?;
        return json_ok(&serde_json::json!({ "ok": true, "blocks": rows }), origin);
    }

    if (method == Method::Post && path == "/api/safety/unblock")
        || (method == Method::Delete && path == "/api/safety/block")
    {
        let Ok(body) = req.json::<UnblockBody>().await else {
            return json_err(400, "Du lieu bo chan khong hop le", origin);
        };
        let target_uid = body.target_user_id.trim();
        if target_uid.is_empty() {
            return json_err(400, "Thieu target_user_id", origin);
        }
        db.prepare(
            "DELETE FROM blocks_reports WHERE reporter_id = ?1 AND target_user_id = ?2 AND kind = 'block'",
        )
        .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(target_uid)])?
        .run()
        .await?;
        return json_ok(&serde_json::json!({ "ok": true }), origin);
    }

    if method == Method::Post && path == "/api/safety/block" {
        let Ok(body) = req.json::<SafetyBody>().await else {
            return json_err(400, "Du lieu bao cao loi", origin);
        };
        let target_uid = body.target_user_id.unwrap_or_default().trim().to_string();
        if body.kind == "block" {
            if target_uid.is_empty() || target_uid == ctx.user.id {
                return json_err(400, "Khong the chan tai khoan nay", origin);
            }
            let already_blocked = db
                .prepare("SELECT id FROM blocks_reports WHERE reporter_id = ?1 AND target_user_id = ?2 AND kind = 'block' LIMIT 1")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_uid)])?
                .first::<Value>(None)
                .await?
                .is_some();
            if !already_blocked {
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
            }
            let _ = db
                .prepare("DELETE FROM contacts WHERE (owner_id = ?1 AND contact_user_id = ?2) OR (owner_id = ?2 AND contact_user_id = ?1)")
                .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_uid)])?
                .run()
                .await;
            return json_ok(&serde_json::json!({ "ok": true }), origin);
        }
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
            return json_err(
                404,
                "Khong tim thay nguoi dung voi @username hoac ID nay",
                origin,
            );
        };
        if target_user_id == ctx.user.id {
            return json_err(400, "Khong the tu ket ban voi chinh minh", origin);
        }
        if let Some(msg) = block_error_for_action(&db, &ctx.user.id, &target_user_id, "gửi lời mời kết bạn").await? {
            return json_err(403, &msg, origin);
        }

        let already_friend = db
            .prepare("SELECT status FROM contacts WHERE ((owner_id = ?1 AND contact_user_id = ?2) OR (owner_id = ?2 AND contact_user_id = ?1)) AND status = 'accepted' LIMIT 1")
            .bind(&[JsValue::from_str(&ctx.user.id), JsValue::from_str(&target_user_id)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if already_friend {
            for (a, b) in [
                (&ctx.user.id, &target_user_id),
                (&target_user_id, &ctx.user.id),
            ] {
                let _ = db
                    .prepare("INSERT OR REPLACE INTO contacts (owner_id, contact_user_id, nickname, status, created_at) VALUES (?1, ?2, '', 'accepted', ?3)")
                    .bind(&[JsValue::from_str(a), JsValue::from_str(b), JsValue::from_f64(now as f64)])?
                    .run()
                    .await;
            }
            return json_ok(
                &serde_json::json!({ "ok": true, "status": "accepted" }),
                origin,
            );
        }

        let reverse_pending = db
            .prepare(
                "SELECT status FROM contacts WHERE owner_id = ?1 AND contact_user_id = ?2 LIMIT 1",
            )
            .bind(&[
                JsValue::from_str(&target_user_id),
                JsValue::from_str(&ctx.user.id),
            ])?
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
            return json_ok(
                &serde_json::json!({ "ok": true, "status": "accepted", "chat": chat }),
                origin,
            );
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

        return json_ok(
            &serde_json::json!({ "ok": true, "status": "pending" }),
            origin,
        );
    }

    if method == Method::Post && path == "/api/contacts/accept" {
        let Ok(body) = req.json::<AcceptContactBody>().await else {
            return json_err(400, "Du lieu xac nhan ket ban loi", origin);
        };
        let pending = db
            .prepare(
                "SELECT status FROM contacts WHERE owner_id = ?1 AND contact_user_id = ?2 LIMIT 1",
            )
            .bind(&[
                JsValue::from_str(&body.requester_id),
                JsValue::from_str(&ctx.user.id),
            ])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !pending {
            return json_err(
                404,
                "Loi moi ket ban khong ton tai hoac da duoc xu ly",
                origin,
            );
        }

        db.prepare(
            "UPDATE contacts SET status = 'accepted' WHERE owner_id = ?1 AND contact_user_id = ?2",
        )
        .bind(&[
            JsValue::from_str(&body.requester_id),
            JsValue::from_str(&ctx.user.id),
        ])?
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
        return json_ok(
            &serde_json::json!({ "ok": true, "public_key": pub_key }),
            origin,
        );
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
            .bind(&[
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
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
            .and_then(|v| {
                v.get("chat_type")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| "direct".to_string());
        let is_group_chat = chat_type_str != "direct";
        let is_video = body.video.unwrap_or(false);
        let is_missed = body.missed.unwrap_or(false);
        let is_declined = body.declined.unwrap_or(false);
        let is_busy = body.busy.unwrap_or(false);
        let is_ended = body.ended.unwrap_or(false);
        let reason_str = if is_busy {
            "busy"
        } else if is_declined {
            "declined"
        } else if is_missed {
            "missed"
        } else {
            "ended"
        };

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
                        init.with_method(Method::Post)
                            .with_body(Some(JsValue::from_str(&hangup_evt)));
                        if let Ok(b_req) =
                            Request::new_with_init("https://internal/broadcast", &init)
                        {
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
                                init.with_method(Method::Post)
                                    .with_body(Some(JsValue::from_str(&ws_call_msg)));
                                if let Ok(b_req) =
                                    Request::new_with_init("https://internal/broadcast", &init)
                                {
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
            .bind(&[
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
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
                                let _ =
                                    crate::push::send_push_to_user(env, uid, &cancel_payload).await;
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
                            if let Err(msg) =
                                check_contact_policy(&db, &ctx.user.id, uid, true).await
                            {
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
            .bind(&[
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Ban khong thuoc phong goi nay", origin);
        }
        let (Ok(app_id_sec), Ok(app_token_sec)) =
            (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN"))
        else {
            return json_err(503, "Chua cau hinh CALLS_APP_ID / CALLS_APP_TOKEN", origin);
        };
        let app_id = app_id_sec.to_string();
        let app_token = app_token_sec.to_string();
        let url = format!(
            "https://rtc.live.cloudflare.com/v1/apps/{}/sessions/new",
            app_id.trim()
        );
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
        let parsed: Value =
            serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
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
        let (Ok(app_id_sec), Ok(app_token_sec)) =
            (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN"))
        else {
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
        let _ = hdrs.set(
            "Authorization",
            &format!("Bearer {}", app_token_sec.to_string().trim()),
        );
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
            return json_err(
                502,
                &format!("Loi dang ky tracks SFU ({}): {}", st, txt),
                origin,
            );
        }
        let parsed: Value =
            serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
        return json_ok(&parsed, origin);
    }

    if method == Method::Put && path == "/api/calls/sfu/renegotiate" {
        let Ok(body) = req.json::<SfuRenegotiateReq>().await else {
            return json_err(400, "Du lieu renegotiate SFU khong hop le", origin);
        };
        if body.session_id.trim().is_empty() {
            return json_err(400, "Thieu session_id SFU", origin);
        }
        let (Ok(app_id_sec), Ok(app_token_sec)) =
            (env.secret("CALLS_APP_ID"), env.secret("CALLS_APP_TOKEN"))
        else {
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
        let _ = hdrs.set(
            "Authorization",
            &format!("Bearer {}", app_token_sec.to_string().trim()),
        );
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
            return json_err(
                502,
                &format!("Loi renegotiate SFU ({}): {}", st, txt),
                origin,
            );
        }
        let parsed: Value =
            serde_json::from_str(&txt).unwrap_or_else(|_| serde_json::json!({ "raw": txt }));
        return json_ok(&parsed, origin);
    }

    json_err(404, "Endpoint khong ton tai", origin)
}
