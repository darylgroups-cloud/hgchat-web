#![allow(unused_imports, dead_code)]
use super::api::*;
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
            .bind(&[
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
            .first::<Value>(None)
            .await?
            .and_then(|v| {
                v.get("role")
                    .and_then(|r| r.as_str())
                    .map(|s| s.to_string())
            });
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
        let stored_name = if is_enc {
            "encrypted.enc".to_string()
        } else {
            body.file_name.clone()
        };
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
            .prepare(
                "SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1",
            )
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
            .prepare(
                "SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1",
            )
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

        let complete_url =
            match presign_r2_multipart_complete(env, &body.media_key, body.upload_id.trim(), 600) {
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
            .prepare(
                "SELECT chat_id, uploader_id, is_attached FROM media_files WHERE media_key = ?1",
            )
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
            .bind(&[
                JsValue::from_str(&body.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
            .first::<Value>(None)
            .await?
            .and_then(|v| {
                v.get("role")
                    .and_then(|r| r.as_str())
                    .map(|s| s.to_string())
            });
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
        let stored_name = if is_enc {
            "encrypted.enc".to_string()
        } else {
            body.file_name.clone()
        };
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
            .bind(&[
                JsValue::from_str(&m.chat_id),
                JsValue::from_str(&ctx.user.id),
            ])?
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

    json_err(404, "Not found", origin)
}
