pub mod push;
pub mod middleware;
pub mod models;
pub mod realtime;
pub mod routes;
pub mod services;

use middleware::auth::{authenticate, verify_firebase_token};
use middleware::security::{apply_security_headers, json_err, json_ok, now_ms, resolve_origin};
use routes::api::handle_api;
use serde::Deserialize;
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

#[derive(Deserialize)]
struct ExpiredMediaRow {
    media_key: String,
}

#[derive(Deserialize)]
struct MemberIdRow {
    user_id: String,
}

#[derive(Deserialize)]
struct RealtimeNotifyReq {
    chat_id: String,
    #[serde(default)]
    call_id: Option<String>,
    event: String,
    #[serde(default)]
    message: Value,
    #[serde(default)]
    video: bool,
}

pub async fn notify_user_inbox(env: &Env, target_user_id: &str, outbound_json: &str) {
    if let Ok(ns) = env.durable_object("CHAT_ROOM") {
        let inbox_room = format!("inbox:{}", target_user_id);
        if let Ok(id) = ns.id_from_name(&inbox_room) {
            if let Ok(stub) = id.get_stub() {
                let mut init = RequestInit::new();
                init.with_method(Method::Post)
                    .with_body(Some(JsValue::from_str(outbound_json)));
                if let Ok(b_req) = Request::new_with_init("https://internal/broadcast", &init) {
                    let _ = stub.fetch_with_request(b_req).await;
                }
            }
        }
    }
}

#[event(fetch)]
async fn main(mut req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let origin = resolve_origin(&req, &env);
    let path = req.path();

    if req.method() == Method::Options {
        let empty = Response::empty()?.with_status(204);
        return apply_security_headers(empty, &origin);
    }

    if path == "/robots.txt" {
        let mut resp = Response::ok("User-agent: *\nDisallow: /\n")?;
        let _ = resp.headers_mut().set("Content-Type", "text/plain; charset=utf-8");
        return apply_security_headers(resp, &origin);
    }
    let client_ip = req.headers().get("CF-Connecting-IP").ok().flatten().unwrap_or_else(|| "unknown".to_string());
    if middleware::security::is_ip_honeypot_banned(&client_ip) {
        return json_err(403, "ACCESS_DENIED", &origin);
    }
    if middleware::security::is_honeypot_trap_path(&req.path()) {
        middleware::security::ban_ip_honeypot(&client_ip);
        return json_err(403, "ACCESS_DENIED", &origin);
    }
    let is_ws = req.headers().get("Upgrade").ok().flatten().map(|v| v.eq_ignore_ascii_case("websocket")).unwrap_or(false);
    if is_ws {
        let req_origin = req.headers().get("Origin").ok().flatten().unwrap_or_default();
        let ua = req.headers().get("User-Agent").ok().flatten().unwrap_or_default();
        let valid_ws = req_origin == origin || req_origin == "https://hgchat.darylgroups.workers.dev" || ua.starts_with("HgChatClient/");
        if !valid_ws {
            return json_err(403, "ACCESS_DENIED", &origin);
        }
    }
    if req.path().starts_with("/api/") {
        if let Ok(Some(cl)) = req.headers().get("Content-Length") {
            if cl.parse::<usize>().unwrap_or(0) > 262_144 {
                return json_err(413, "PAYLOAD_TOO_LARGE", &origin);
            }
        }
    }
    if let Some(bot_reason) = middleware::security::is_blocked_bot_or_scanner(&req) {
        let _ = middleware::security::check_rate_limit(&format!("bot_ban:{}", client_ip), 1, 300_000);
        return json_err(403, bot_reason, &origin);
    }
    let is_write = matches!(req.method(), Method::Post | Method::Put | Method::Delete | Method::Patch);
    if is_write && !middleware::security::check_rate_limit(&format!("ip_w:{}", client_ip), 60, 60_000) {
        return json_err(429, "Vuot gioi han tan suat ghi du lieu", &origin);
    }
    if !middleware::security::check_rate_limit(&format!("ip_r:{}", client_ip), 240, 60_000) {
        return json_err(429, "Vuot gioi han tan suat truy cap", &origin);
    }

    if path == "/ws/inbox" {
        let url = req.url()?;
        let token = url
            .query_pairs()
            .find(|(k, _)| k == "token")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
        let project_id = env.var("FIREBASE_PROJECT_ID")?.to_string();
        let device_id = url
            .query_pairs()
            .find(|(k, _)| k == "device_id")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
        let Ok((uid, _email, name, _pic)) = verify_firebase_token(&token, &project_id).await else {
            return json_err(401, "Inbox token khong hop le", &origin);
        };
        if !device_id.is_empty() {
            if let Ok(db) = env.d1("DB") {
                if let Ok(stmt) = db.prepare("SELECT active_device_id FROM users WHERE id = ?1").bind(&[JsValue::from_str(&uid)]) {
                    if let Ok(Some(row)) = stmt.first::<Value>(None).await {
                        let active = row.get("active_device_id").and_then(|v| v.as_str()).unwrap_or_default();
                        if !active.is_empty() && active != device_id {
                            return json_err(401, "SESSION_KICKED", &origin);
                        }
                    }
                }
            }
        }

        let mut forward_url = url.clone();
        forward_url
            .query_pairs_mut()
            .clear()
            .append_pair("user_id", &uid)
            .append_pair("display_name", &name)
            .append_pair("device_id", &device_id)
            .append_pair("hide_online", "1");
        let mut init = RequestInit::new();
        init.with_method(Method::Get)
            .with_headers(req.headers().clone());
        let forward_req = Request::new_with_init(forward_url.as_str(), &init)?;
        let inbox_room = format!("inbox:{}", uid);
        let ns = env.durable_object("CHAT_ROOM")?;
        let stub = ns.id_from_name(&inbox_room)?.get_stub()?;
        return stub.fetch_with_request(forward_req).await;
    }

    if path == "/api/realtime/notify" && req.method() == Method::Post {
        let auth_header = req.headers().get("Authorization")?.unwrap_or_default();
        let token = auth_header.strip_prefix("Bearer ").unwrap_or_default().trim();
        let project_id = env.var("FIREBASE_PROJECT_ID")?.to_string();
        let Ok((uid, _email, name, _pic)) = verify_firebase_token(token, &project_id).await else {
            return json_err(401, "Token khong hop le", &origin);
        };

        let Ok(payload) = req.json::<RealtimeNotifyReq>().await else {
            return json_err(400, "Du lieu thong bao khong hop le", &origin);
        };

        let db = env.d1("DB")?;
        let is_member = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(&payload.chat_id), JsValue::from_str(&uid)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Khong co quyen truy cap phong", &origin);
        }

        let peers = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id != ?2")
            .bind(&[JsValue::from_str(&payload.chat_id), JsValue::from_str(&uid)])?
            .all()
            .await?
            .results::<MemberIdRow>()?;

        let outbound = serde_json::json!({
            "type": "inbox_event",
            "event": payload.event,
            "chat_id": payload.chat_id,
            "call_id": payload.call_id,
            "sender_id": uid,
            "sender_name": name,
            "message": payload.message,
            "video": payload.video,
            "ts": now_ms()
        })
        .to_string();

        for peer in peers {
            notify_user_inbox(&env, &peer.user_id, &outbound).await;
        }

        return json_ok(&serde_json::json!({ "ok": true }), &origin);
    }

    if let Some(chat_id) = path.strip_prefix("/ws/chat/") {
        let url = req.url()?;
        let token = url
            .query_pairs()
            .find(|(k, _)| k == "token")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
        let project_id = env.var("FIREBASE_PROJECT_ID")?.to_string();
        let Ok((uid, _email, name, _pic)) = verify_firebase_token(&token, &project_id).await else {
            return json_err(401, "WebSocket token khong hop le", &origin);
        };

        let db = env.d1("DB")?;
        let is_member = db
            .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?1 AND user_id = ?2")
            .bind(&[JsValue::from_str(chat_id), JsValue::from_str(&uid)])?
            .first::<Value>(None)
            .await?
            .is_some();
        if !is_member {
            return json_err(403, "Khong co quyen truy cap phong WebSocket", &origin);
        }

        let hide_online = db
            .prepare("SELECT hide_online_status FROM user_settings WHERE user_id = ?1")
            .bind(&[JsValue::from_str(&uid)])?
            .first::<Value>(None)
            .await?
            .and_then(|v| v.get("hide_online_status").and_then(|n| n.as_i64()))
            .unwrap_or(0);

        let mut forward_url = url.clone();
        forward_url
            .query_pairs_mut()
            .clear()
            .append_pair("user_id", &uid)
            .append_pair("display_name", &name)
            .append_pair("hide_online", if hide_online != 0 { "1" } else { "0" });
        let mut init = RequestInit::new();
        init.with_method(Method::Get)
            .with_headers(req.headers().clone());
        let forward_req = Request::new_with_init(forward_url.as_str(), &init)?;
        let ns = env.durable_object("CHAT_ROOM")?;
        let stub = ns.id_from_name(chat_id)?.get_stub()?;
        return stub.fetch_with_request(forward_req).await;
    }

    if path.starts_with("/api/") {
        return match authenticate(&req, &env).await {
            Ok(auth_ctx) => handle_api(req, &env, &auth_ctx, &origin).await,
            Err(err_msg) => json_err(401, &err_msg, &origin),
        };
    }

    let ua_hdr = req.headers().get("User-Agent").ok().flatten().unwrap_or_default();
    let chal_secret = format!("hg-gate-{}", env.var("FIREBASE_PROJECT_ID").map(|v| v.to_string()).unwrap_or_default());
    if path == "/__hg_challenge.js" {
        return apply_security_headers(middleware::challenge::serve_challenge_js()?, &origin);
    }
    if path == "/__hg_verify" && req.method() == Method::Post {
        return apply_security_headers(middleware::challenge::handle_verify(req, &client_ip, &ua_hdr, &chal_secret).await?, &origin);
    }
    let is_html_nav = req.method() == Method::Get && (path == "/" || !path.contains('.')) && !ua_hdr.contains("HgChatClient");
    if is_html_nav && !middleware::challenge::has_valid_clearance(&req, &client_ip, &ua_hdr, &chal_secret) {
        return apply_security_headers(middleware::challenge::serve_challenge_html(&client_ip, &ua_hdr, &chal_secret)?, &origin);
    }
    let resp = env.get_binding::<Fetcher>("ASSETS")?.fetch_request(req).await?;
    { let mut raw = resp; let st = raw.status_code(); let hdrs = raw.headers().clone(); let body = raw.bytes().await?; let mut fresh = Response::from_bytes(body)?.with_status(st); for (hk, hv) in hdrs.entries() { let _ = fresh.headers_mut().set(&hk, &hv); } apply_security_headers(fresh, &origin) }
}

#[event(scheduled)]
async fn scheduled(_event: ScheduledEvent, env: Env, _ctx: ScheduleContext) {
    let Ok(db) = env.d1("DB") else {
        return;
    };
    let now = now_ms();
    let orphan_cutoff = now - 86_400_000;

    if let Ok(stmt) = db
        .prepare("SELECT media_key FROM media_files WHERE (expires_at > 0 AND expires_at <= ?1) OR (is_attached = 0 AND created_at <= ?2) LIMIT 100")
        .bind(&[JsValue::from_f64(now as f64), JsValue::from_f64(orphan_cutoff as f64)])
    {
        if let Ok(rows) = stmt.all().await.and_then(|r| r.results::<ExpiredMediaRow>()) {
            if let Ok(bucket) = env.bucket("MEDIA_BUCKET") {
                for item in &rows {
                    let _ = bucket.delete(&item.media_key).await;
                }
            }
            for item in &rows {
                if let Ok(del) = db
                    .prepare("DELETE FROM media_files WHERE media_key = ?1")
                    .bind(&[JsValue::from_str(&item.media_key)])
                {
                    let _ = del.run().await;
                }
            }
        }
    }

    if let Ok(stmt) = db
        .prepare("DELETE FROM messages WHERE expires_at > 0 AND expires_at <= ?1")
        .bind(&[JsValue::from_f64(now as f64)])
    {
        let _ = stmt.run().await;
    }
}
