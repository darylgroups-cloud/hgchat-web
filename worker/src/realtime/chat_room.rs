use crate::middleware::security::now_ms;
use crate::realtime::hg_proto::{HgCryptoState, MAGIC, OP_EPHEMERAL, OP_HANDSHAKE, OP_MSG_BIN};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use worker::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WsSessionMeta {
    #[serde(default)]
    conn_id: String,
    #[serde(default)]
    device_id: String,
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
        if meta.proto.is_ready() {
            if let Some(frame) = meta.proto.encrypt(opcode, 0, json_text.as_bytes()) {
                let _ = sock.serialize_attachment(&meta);
                let _ = sock.send_with_bytes(&frame);
                return;
            }
        }
    }
    let _ = sock.send_with_str(json_text);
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

            for sock in self.state.get_websockets() {
                if ev_type == "session_kicked" && !active_dev.is_empty() {
                    if let Ok(Some(peer)) = sock.deserialize_attachment::<WsSessionMeta>() {
                        if peer.device_id == active_dev {
                            continue;
                        }
                    }
                }
                send_to_peer(&sock, OP_MSG_BIN, &body_text);
                if ev_type == "session_kicked" {
                    let _ = sock.close(Some(4001), Some("session_kicked"));
                }
            }
            if ev_type == "webrtc_hangup" || ev_type == "webrtc_busy" || ev_type == "call_declined" {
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
        let mut hide_online = false;
        for (k, v) in url.query_pairs() {
            if k == "user_id" {
                user_id = v.into_owned();
            } else if k == "display_name" {
                display_name = v.into_owned();
            } else if k == "device_id" {
                device_id = v.into_owned();
            } else if k == "hide_online" {
                hide_online = v == "1";
            }
        }
        if user_id.is_empty() {
            return Response::error("Unauthorized WebSocket session", 401);
        }

        let pair = WebSocketPair::new()?;
        let mut cid_bytes = [0u8; 8];
        let _ = getrandom::getrandom(&mut cid_bytes);
        let meta = WsSessionMeta {
            conn_id: hex::encode(cid_bytes),
            device_id: device_id.clone(),
            user_id: user_id.clone(),
            display_name: display_name.clone(),
            hide_online,
            proto: HgCryptoState::new_responder(),
        };
        pair.server.serialize_attachment(&meta)?;
        self.state.accept_web_socket(&pair.server);

        if !hide_online {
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
                    if peer.user_id != meta.user_id {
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
            WebSocketIncomingMessage::String(txt) => (OP_MSG_BIN, txt),
        };

        let Ok(mut payload) = serde_json::from_str::<Value>(&raw_text) else {
            return Ok(());
        };

        let msg_type = payload
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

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
            obj.insert("sender_name".into(), Value::String(sender.display_name.clone()));
            obj.insert("server_ts".into(), Value::Number(now.into()));
        }

        let outbound = payload.to_string();
        let out_op = if opcode == OP_EPHEMERAL { OP_EPHEMERAL } else { OP_MSG_BIN };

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
            if let Ok(Some(mut cached)) = self.state.storage().get::<CachedCallPayload>("cached_call").await {
                let same_call = cached.call_id.is_empty() || msg_call_id.is_empty() || cached.call_id == msg_call_id;
                if cached.sender_id == sender.user_id && same_call && now - cached.ts < 45_000 && cached.ice_list.len() < 64 {
                    if outbound.contains("relay") {
                        cached.ice_list.insert(0, outbound.clone());
                    } else {
                        cached.ice_list.push(outbound.clone());
                    }
                    let _ = self.state.storage().put("cached_call", &cached).await;
                }
            }
        } else if msg_type == "webrtc_hangup" || msg_type == "webrtc_busy" || msg_type == "call_declined" || msg_type == "webrtc_answer" {
            let _ = self.state.storage().delete("cached_call").await;
        } else if msg_type == "webrtc_ready" {
            if let Ok(Some(cached)) = self.state.storage().get::<CachedCallPayload>("cached_call").await {
                let same_call = cached.call_id.is_empty() || msg_call_id.is_empty() || cached.call_id == msg_call_id;
                if cached.sender_id != sender.user_id && same_call && now - cached.ts < 45_000 {
                    send_to_peer(&ws, OP_MSG_BIN, &cached.offer_json);
                    for ice_json in &cached.ice_list {
                        send_to_peer(&ws, OP_MSG_BIN, ice_json);
                    }
                }
            }
        }

        let is_call_signal = msg_type.starts_with("webrtc_") || msg_type == "call_declined";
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
        if let Ok(Some(sender)) = ws.deserialize_attachment::<WsSessionMeta>() {
            if !sender.hide_online {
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
