use crate::middleware::auth::verify_firebase_token;
use crate::middleware::security::now_ms;
use crate::realtime::hg_proto::{HgCryptoState, MAGIC, OP_EPHEMERAL, OP_HANDSHAKE, OP_MSG_BIN};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WsSessionMeta {
    #[serde(default)]
    conn_id: String,
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    chat_id: String,
    #[serde(default)]
    is_inbox: bool,
    #[serde(default)]
    authenticated: bool,
    user_id: String,
    display_name: String,
    hide_online: bool,
    #[serde(default)]
    proto: HgCryptoState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedCallPayload {
    sender_id: String,
    #[serde(default)]
    call_id: String,
    offer_json: String,
    ice_list: Vec<String>,
    ts: i64,
}

fn send_to_peer(sock: &WebSocket, opcode: u8, json_text: &str) {
    if let Ok(Some(mut meta)) = sock.deserialize_attachment::<WsSessionMeta>() {
        if meta.authenticated && meta.proto.is_ready() {
            if let Some(frame) = meta.proto.encrypt(opcode, 0, json_text.as_bytes()) {
                let _ = sock.serialize_attachment(&meta);
                let _ = sock.send_with_bytes(&frame);
            }
        }
    }
}

#[durable_object]
pub struct ChatRoom {
    state: State,
    #[allow(dead_code)]
    env: Env,
}

impl DurableObject for ChatRoom {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        let url = req.url()?;
        if req.method() == Method::Post && url.path().ends_with("/broadcast") {
            let body_text = req.text().await?;
            let parsed = serde_json::from_str::<Value>(&body_text).ok();
            let ev_type = parsed
                .as_ref()
                .and_then(|v| v.get("type"))
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let active_dev = parsed
                .as_ref()
                .and_then(|v| v.get("active_device_id"))
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let revoked_dev = parsed
                .as_ref()
                .and_then(|v| v.get("revoked_device_id"))
                .and_then(|v| v.as_str())
                .unwrap_or_default();

            for sock in self.state.get_websockets() {
                if ev_type == "session_kicked" {
                    if let Ok(Some(peer)) = sock.deserialize_attachment::<WsSessionMeta>() {
                        if !revoked_dev.is_empty() {
                            if !peer.device_id.is_empty() && peer.device_id != revoked_dev {
                                continue;
                            }
                        } else if !active_dev.is_empty() && peer.device_id == active_dev {
                            continue;
                        }
                    }
                }
                send_to_peer(&sock, OP_MSG_BIN, &body_text);
                if ev_type == "session_kicked" {
                    let _ = sock.close(Some(4001), Some("session_kicked"));
                }
            }
            if ev_type == "webrtc_hangup" || ev_type == "webrtc_busy" || ev_type == "call_declined"
            {
                let _ = self.state.storage().delete("cached_call").await;
            }
            return Response::ok("ok");
        }

        let upgrade = req.headers().get("Upgrade")?.unwrap_or_default();
        if upgrade.to_lowercase() != "websocket" {
            return Response::error("Expected WebSocket Upgrade", 426);
        }

        let mut user_id = String::new();
        let mut display_name = String::from("Thanh vien");
        let mut device_id = String::new();
        let mut chat_id = String::new();
        let mut is_inbox = false;
        let mut auth_pending = false;
        let mut hide_online = false;
        for (k, v) in url.query_pairs() {
            if k == "user_id" {
                user_id = v.into_owned();
            } else if k == "display_name" {
                display_name = v.into_owned();
            } else if k == "device_id" {
                device_id = v.into_owned();
            } else if k == "chat_id" {
                chat_id = v.into_owned();
            } else if k == "is_inbox" {
                is_inbox = v == "1";
            } else if k == "auth_pending" {
                auth_pending = v == "1";
            } else if k == "hide_online" {
                hide_online = v == "1";
            }
        }
        let authenticated = !auth_pending && !user_id.is_empty();
        if !authenticated && !auth_pending {
            return Response::error("Unauthorized WebSocket session", 401);
        }

        let pair = WebSocketPair::new()?;
        let mut cid_bytes = [0u8; 8];
        let _ = getrandom::getrandom(&mut cid_bytes);
        let meta = WsSessionMeta {
            conn_id: hex::encode(cid_bytes),
            device_id: device_id.clone(),
            chat_id,
            is_inbox,
            authenticated,
            user_id: user_id.clone(),
            display_name: display_name.clone(),
            hide_online,
            proto: HgCryptoState::new_responder(),
        };
        pair.server.serialize_attachment(&meta)?;
        self.state.accept_web_socket(&pair.server);

        if authenticated && !hide_online {
            let presence_msg = serde_json::json!({
                "type": "presence",
                "user_id": user_id,
                "display_name": display_name,
                "status": "online",
                "ts": now_ms()
            })
            .to_string();

            for sock in self.state.get_websockets() {
                if let Ok(Some(peer)) = sock.deserialize_attachment::<WsSessionMeta>() {
                    if peer.authenticated && peer.user_id != meta.user_id {
                        send_to_peer(&sock, OP_EPHEMERAL, &presence_msg);
                    }
                }
            }
        }

        Response::from_websocket(pair.client)
    }

    async fn websocket_message(
        &self,
        ws: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> Result<()> {
        let Some(mut sender) = ws.deserialize_attachment::<WsSessionMeta>().ok().flatten() else {
            return Ok(());
        };

        let (opcode, raw_text) = match message {
            WebSocketIncomingMessage::Binary(bytes) => {
                if bytes.len() >= 4 && bytes[0..3] == MAGIC && bytes[3] == OP_HANDSHAKE {
                    if let Some(reply) = sender.proto.accept_and_reply_handshake(&bytes) {
                        let _ = ws.serialize_attachment(&sender);
                        let _ = ws.send_with_bytes(&reply);
                    }
                    return Ok(());
                }
                let Some((op, plain)) = sender.proto.decrypt(&bytes) else {
                    return Ok(());
                };
                let _ = ws.serialize_attachment(&sender);
                let Ok(txt) = String::from_utf8(plain) else {
                    return Ok(());
                };
                (op, txt)
            }
            WebSocketIncomingMessage::String(_) => {
                let _ = ws.close(Some(1008), Some("Encrypted hg-proto binary required"));
                return Ok(());
            }
        };

        let Ok(mut payload) = serde_json::from_str::<Value>(&raw_text) else {
            return Ok(());
        };

        let msg_type = payload
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        if !sender.authenticated {
            if msg_type != "auth" {
                let _ = ws.close(Some(4003), Some("Authentication required"));
                return Ok(());
            }
            let token = payload
                .get("token")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim();
            let req_dev = payload
                .get("device_id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim();
            let Ok(proj_var) = self.env.var("FIREBASE_PROJECT_ID") else {
                let _ = ws.close(Some(1011), Some("Server config error"));
                return Ok(());
            };
            let Ok((uid, _email, name, _pic)) =
                verify_firebase_token(token, &proj_var.to_string()).await
            else {
                let _ = ws.close(Some(4001), Some("Invalid auth token"));
                return Ok(());
            };
            if sender.is_inbox && !sender.user_id.is_empty() && sender.user_id != uid {
                let _ = ws.close(Some(4003), Some("UID mismatch"));
                return Ok(());
            }
            let Ok(db) = self.env.d1("DB") else {
                let _ = ws.close(Some(1011), Some("DB unavailable"));
                return Ok(());
            };
            if let Ok(stmt) = db
                .prepare("SELECT is_disabled FROM users WHERE id = ?1")
                .bind(&[JsValue::from_str(&uid)])
            {
                if let Ok(Some(row)) = stmt.first::<Value>(None).await {
                    let disabled = row.get("is_disabled").and_then(|v| v.as_i64()).unwrap_or(0);
                    if disabled != 0 {
                        let _ = ws.close(Some(4003), Some("Account disabled"));
                        return Ok(());
                    }
                }
            }
            let eff_dev = if !req_dev.is_empty() {
                req_dev
            } else {
                sender.device_id.as_str()
            };
            if !eff_dev.is_empty() {
                let dev_key = format!("{}_{}", uid, eff_dev);
                if let Ok(stmt) = db
                    .prepare("SELECT is_revoked FROM devices WHERE id = ?1")
                    .bind(&[JsValue::from_str(&dev_key)])
                {
                    if let Ok(Some(row)) = stmt.first::<Value>(None).await {
                        let revoked =
                            row.get("is_revoked").and_then(|v| v.as_i64()).unwrap_or(0);
                        if revoked != 0 {
                            let _ = ws.close(Some(4001), Some("SESSION_KICKED"));
                            return Ok(());
                        }
                    }
                }
            }
            if !sender.is_inbox {
                let is_member = db
                    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
                    .bind(&[JsValue::from_str(&sender.chat_id), JsValue::from_str(&uid)])?
                    .first::<Value>(None)
                    .await?
                    .is_some();
                if !is_member {
                    let _ = ws.close(Some(4003), Some("Not a chat member"));
                    return Ok(());
                }
                let hide = db
                    .prepare("SELECT hide_online_status FROM user_settings WHERE user_id = ?1")
                    .bind(&[JsValue::from_str(&uid)])?
                    .first::<Value>(None)
                    .await?
                    .and_then(|v| v.get("hide_online_status").and_then(|n| n.as_i64()))
                    .unwrap_or(0);
                sender.hide_online = hide != 0;
            }

            sender.user_id = uid.clone();
            sender.display_name = name.clone();
            if !req_dev.is_empty() {
                sender.device_id = req_dev.to_string();
            }
            sender.authenticated = true;

            let auth_ok = serde_json::json!({ "type": "auth_ok", "user_id": uid }).to_string();
            if let Some(frame) = sender.proto.encrypt(OP_EPHEMERAL, 0, auth_ok.as_bytes()) {
                let _ = ws.serialize_attachment(&sender);
                let _ = ws.send_with_bytes(&frame);
            } else {
                let _ = ws.serialize_attachment(&sender);
            }

            if !sender.is_inbox && !sender.hide_online {
                let presence_msg = serde_json::json!({
                    "type": "presence",
                    "user_id": sender.user_id,
                    "display_name": sender.display_name,
                    "status": "online",
                    "ts": now_ms()
                })
                .to_string();
                for sock in self.state.get_websockets() {
                    if let Ok(Some(peer)) = sock.deserialize_attachment::<WsSessionMeta>() {
                        if peer.authenticated && peer.user_id != sender.user_id {
                            send_to_peer(&sock, OP_EPHEMERAL, &presence_msg);
                        }
                    }
                }
            }
            return Ok(());
        }

        if msg_type == "ping" {
            let pong = serde_json::json!({ "type": "pong", "ts": now_ms() }).to_string();
            send_to_peer(&ws, OP_EPHEMERAL, &pong);
            return Ok(());
        }

        let target_user_id = payload
            .get("to_user_id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let now = now_ms();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("sender_id".into(), Value::String(sender.user_id.clone()));
            obj.insert(
                "sender_name".into(),
                Value::String(sender.display_name.clone()),
            );
            obj.insert("server_ts".into(), Value::Number(now.into()));
        }

        let outbound = payload.to_string();
        let out_op = if opcode == OP_EPHEMERAL {
            OP_EPHEMERAL
        } else {
            OP_MSG_BIN
        };

        let msg_call_id = payload
            .get("call_id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        // Cache transient WebRTC offer & ICE so late-joining mobile APK receives them immediately
        if msg_type == "webrtc_offer" {
            let cached = CachedCallPayload {
                sender_id: sender.user_id.clone(),
                call_id: msg_call_id,
                offer_json: outbound.clone(),
                ice_list: Vec::new(),
                ts: now,
            };
            let _ = self.state.storage().put("cached_call", &cached).await;
        } else if msg_type == "webrtc_ice" {
            if let Ok(Some(mut cached)) = self
                .state
                .storage()
                .get::<CachedCallPayload>("cached_call")
                .await
            {
                let same_call = cached.call_id.is_empty()
                    || msg_call_id.is_empty()
                    || cached.call_id == msg_call_id;
                if cached.sender_id == sender.user_id
                    && same_call
                    && now - cached.ts < 45_000
                    && cached.ice_list.len() < 64
                {
                    if outbound.contains("relay") {
                        cached.ice_list.push(outbound.clone());
                    } else {
                        cached.ice_list.insert(0, outbound.clone());
                    }
                    let _ = self.state.storage().put("cached_call", &cached).await;
                }
            }
        } else if msg_type == "webrtc_hangup"
            || msg_type == "webrtc_busy"
            || msg_type == "call_declined"
        {
            let _ = self.state.storage().delete("cached_call").await;
        } else if msg_type == "sfu_joined" {
            let mut sfu_list: Vec<String> = self
                .state
                .storage()
                .get("cached_sfu_events")
                .await
                .ok()
                .flatten()
                .unwrap_or_default();
            sfu_list.retain(|raw| {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
                    let uid = v
                        .get("sender_id")
                        .or_else(|| v.get("user_id"))
                        .and_then(|x| x.as_str())
                        .unwrap_or_default();
                    let cid = v
                        .get("call_id")
                        .and_then(|x| x.as_str())
                        .unwrap_or_default();
                    let ts = v
                        .get("server_ts")
                        .or_else(|| v.get("ts"))
                        .and_then(|x| x.as_i64())
                        .unwrap_or(0);
                    let same_call = msg_call_id.is_empty() || cid.is_empty() || cid == msg_call_id;
                    return uid != sender.user_id && same_call && (now - ts < 3_600_000);
                }
                false
            });
            sfu_list.push(outbound.clone());
            worker::console_log!(
                "[HG-SFU] join user={} call={} active_peers={}",
                sender.user_id,
                msg_call_id,
                sfu_list.len()
            );
            let _ = self
                .state
                .storage()
                .put("cached_sfu_events", &sfu_list)
                .await;
        } else if msg_type == "sfu_left" {
            if let Ok(Some(mut sfu_list)) = self
                .state
                .storage()
                .get::<Vec<String>>("cached_sfu_events")
                .await
            {
                sfu_list.retain(|raw| {
                    serde_json::from_str::<serde_json::Value>(raw)
                        .ok()
                        .and_then(|v| {
                            v.get("sender_id")
                                .or_else(|| v.get("user_id"))
                                .and_then(|x| x.as_str())
                                .map(|u| u != sender.user_id)
                        })
                        .unwrap_or(false)
                });
                let _ = self
                    .state
                    .storage()
                    .put("cached_sfu_events", &sfu_list)
                    .await;
            }
        } else if msg_type == "sfu_sync" {
            if let Ok(Some(sfu_list)) = self
                .state
                .storage()
                .get::<Vec<String>>("cached_sfu_events")
                .await
            {
                for ev_json in &sfu_list {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(ev_json) {
                        let uid = v
                            .get("sender_id")
                            .or_else(|| v.get("user_id"))
                            .and_then(|x| x.as_str())
                            .unwrap_or_default();
                        let cid = v
                            .get("call_id")
                            .and_then(|x| x.as_str())
                            .unwrap_or_default();
                        let ts = v
                            .get("server_ts")
                            .or_else(|| v.get("ts"))
                            .and_then(|x| x.as_i64())
                            .unwrap_or(0);
                        let same_call =
                            msg_call_id.is_empty() || cid.is_empty() || cid == msg_call_id;
                        if uid != sender.user_id && same_call && (now - ts < 3_600_000) {
                            worker::console_log!(
                                "[HG-SFU] replay_peer to={} call={}",
                                sender.user_id,
                                msg_call_id
                            );
                            send_to_peer(&ws, OP_MSG_BIN, ev_json);
                        }
                    }
                }
            }
        } else if msg_type == "webrtc_ready" {
            if let Ok(Some(cached)) = self
                .state
                .storage()
                .get::<CachedCallPayload>("cached_call")
                .await
            {
                let same_call = cached.call_id.is_empty()
                    || msg_call_id.is_empty()
                    || cached.call_id == msg_call_id;
                if cached.sender_id != sender.user_id && same_call && now - cached.ts < 45_000 {
                    send_to_peer(&ws, OP_MSG_BIN, &cached.offer_json);
                    for ice_json in &cached.ice_list {
                        send_to_peer(&ws, OP_MSG_BIN, ice_json);
                    }
                }
            }
        }

        let is_call_signal = msg_type.starts_with("webrtc_")
            || msg_type.starts_with("sfu_")
            || msg_type == "call_declined";
        for sock in self.state.get_websockets() {
            let Ok(Some(peer)) = sock.deserialize_attachment::<WsSessionMeta>() else {
                continue;
            };
            if !sender.conn_id.is_empty() && peer.conn_id == sender.conn_id {
                continue;
            }
            if sender.conn_id.is_empty() && peer.user_id == sender.user_id {
                continue;
            }
            if is_call_signal && peer.user_id == sender.user_id {
                continue;
            }
            if let Some(ref target) = target_user_id {
                if &peer.user_id != target {
                    continue;
                }
            }
            send_to_peer(&sock, out_op, &outbound);
        }
        Ok(())
    }

    async fn websocket_close(
        &self,
        ws: WebSocket,
        _code: usize,
        _reason: String,
        _was_clean: bool,
    ) -> Result<()> {
        if let Ok(Some(meta)) = ws.deserialize_attachment::<WsSessionMeta>() {
            if !meta.authenticated {
                return Ok(());
            }
            let still_online = self.state.get_websockets().into_iter().any(|other| {
                other
                    .deserialize_attachment::<WsSessionMeta>()
                    .ok()
                    .flatten()
                    .map(|m| m.user_id == meta.user_id && m.conn_id != meta.conn_id)
                    .unwrap_or(false)
            });
            if !still_online {
                if let Ok(Some(mut sfu_list)) = self
                    .state
                    .storage()
                    .get::<Vec<String>>("cached_sfu_events")
                    .await
                {
                    let mut left_events: Vec<String> = Vec::new();
                    sfu_list.retain(|raw| {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
                            let uid = v
                                .get("user_id")
                                .and_then(|x| x.as_str())
                                .unwrap_or_default();
                            if uid == meta.user_id {
                                let sess = v
                                    .get("sfu_session_id")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or_default();
                                let cid = v
                                    .get("call_id")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or_default();
                                if !sess.is_empty() {
                                    left_events.push(
                                        serde_json::json!({
                                            "type": "sfu_left",
                                            "user_id": meta.user_id,
                                            "sfu_session_id": sess,
                                            "call_id": cid,
                                            "reason": "disconnect"
                                        })
                                        .to_string(),
                                    );
                                }
                                return false;
                            }
                        }
                        true
                    });
                    if !left_events.is_empty() {
                        let _ = self
                            .state
                            .storage()
                            .put("cached_sfu_events", &sfu_list)
                            .await;
                        worker::console_log!(
                            "[HG-SFU] disconnect_cleanup user={} count={}",
                            meta.user_id,
                            left_events.len()
                        );
                        for sock in self.state.get_websockets() {
                            for ev in &left_events {
                                send_to_peer(&sock, OP_MSG_BIN, ev);
                            }
                        }
                    }
                }
            }
        }
        if let Ok(Some(sender)) = ws.deserialize_attachment::<WsSessionMeta>() {
            if sender.authenticated && !sender.hide_online {
                let offline_msg = serde_json::json!({
                    "type": "presence",
                    "user_id": sender.user_id,
                    "status": "offline",
                    "ts": now_ms()
                })
                .to_string();
                for sock in self.state.get_websockets() {
                    send_to_peer(&sock, OP_EPHEMERAL, &offline_msg);
                }
            }
        }
        Ok(())
    }

    async fn websocket_error(&self, ws: WebSocket, _error: Error) -> Result<()> {
        let _ = ws.close(Some(1011), Some("WebSocket error"));
        Ok(())
    }
}
