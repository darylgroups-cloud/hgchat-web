use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use worker::Env;

type HmacSha256 = Hmac<Sha256>;

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC key error");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

fn utc_stamps() -> (String, String) {
    let d = js_sys::Date::new_0();
    let year = d.get_utc_full_year();
    let month = d.get_utc_month() + 1;
    let day = d.get_utc_date();
    let hour = d.get_utc_hours();
    let min = d.get_utc_minutes();
    let sec = d.get_utc_seconds();
    let date_stamp = format!("{:04}{:02}{:02}", year, month, day);
    let amz_date = format!("{}T{:02}{:02}{:02}Z", date_stamp, hour, min, sec);
    (date_stamp, amz_date)
}

fn url_encode_rfc3986(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

pub fn build_r2_presigned_url_with_query(
    env: &Env,
    method: &str,
    media_key: &str,
    expires_secs: u32,
    extra_query: &[(&str, &str)],
) -> std::result::Result<String, String> {
    let account_id = env
        .secret("R2_ACCOUNT_ID")
        .map(|v| v.to_string())
        .map_err(|_| "Chua cau hinh R2_ACCOUNT_ID tren server")?;
    let access_key = env
        .secret("R2_ACCESS_KEY_ID")
        .map(|v| v.to_string())
        .map_err(|_| "Chua cau hinh R2_ACCESS_KEY_ID tren server")?;
    let secret_key = env
        .secret("R2_SECRET_ACCESS_KEY")
        .map(|v| v.to_string())
        .map_err(|_| "Chua cau hinh R2_SECRET_ACCESS_KEY tren server")?;

    let bucket_owned = env
        .var("R2_BUCKET_NAME")
        .map(|v| v.to_string())
        .unwrap_or_else(|_| "hgchat-media".to_string());
    let bucket = bucket_owned.trim();
    let host = format!("{}.r2.cloudflarestorage.com", account_id.trim());
    let (date_stamp, amz_date) = utc_stamps();

    let encoded_cred = url_encode_rfc3986(&format!(
        "{}/{}/auto/s3/aws4_request",
        access_key.trim(),
        date_stamp
    ));

    let mut query_pairs: Vec<(String, String)> = Vec::with_capacity(5 + extra_query.len());
    query_pairs.push((
        "X-Amz-Algorithm".to_string(),
        "AWS4-HMAC-SHA256".to_string(),
    ));
    query_pairs.push(("X-Amz-Credential".to_string(), encoded_cred));
    query_pairs.push(("X-Amz-Date".to_string(), amz_date.clone()));
    query_pairs.push(("X-Amz-Expires".to_string(), expires_secs.to_string()));
    query_pairs.push(("X-Amz-SignedHeaders".to_string(), "host".to_string()));
    for (k, v) in extra_query {
        query_pairs.push((url_encode_rfc3986(k), url_encode_rfc3986(v)));
    }
    query_pairs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    let canonical_query = query_pairs
        .iter()
        .map(|(k, v)| format!("{}={}", k, v))
        .collect::<Vec<_>>()
        .join("&");

    let canonical_uri = format!("/{}/{}", bucket, media_key);
    let canonical_headers = format!("host:{}\n", host);
    let canonical_request = format!(
        "{}\n{}\n{}\n{}\nhost\nUNSIGNED-PAYLOAD",
        method, canonical_uri, canonical_query, canonical_headers
    );

    let credential_scope = format!("{}/auto/s3/aws4_request", date_stamp);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        credential_scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let k_secret = format!("AWS4{}", secret_key.trim());
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, b"auto");
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    Ok(format!(
        "https://{}{}?{}&X-Amz-Signature={}",
        host, canonical_uri, canonical_query, signature
    ))
}

pub fn build_r2_presigned_url(
    env: &Env,
    method: &str,
    media_key: &str,
    expires_secs: u32,
) -> std::result::Result<String, String> {
    build_r2_presigned_url_with_query(env, method, media_key, expires_secs, &[])
}

pub fn presign_r2_multipart_init(
    env: &Env,
    media_key: &str,
    expires_secs: u32,
) -> std::result::Result<String, String> {
    build_r2_presigned_url_with_query(env, "POST", media_key, expires_secs, &[("uploads", "")])
}

pub fn presign_r2_multipart_part(
    env: &Env,
    media_key: &str,
    upload_id: &str,
    part_number: u32,
    expires_secs: u32,
) -> std::result::Result<String, String> {
    let part_str = part_number.to_string();
    build_r2_presigned_url_with_query(
        env,
        "PUT",
        media_key,
        expires_secs,
        &[("partNumber", &part_str), ("uploadId", upload_id)],
    )
}

pub fn presign_r2_multipart_complete(
    env: &Env,
    media_key: &str,
    upload_id: &str,
    expires_secs: u32,
) -> std::result::Result<String, String> {
    build_r2_presigned_url_with_query(
        env,
        "POST",
        media_key,
        expires_secs,
        &[("uploadId", upload_id)],
    )
}

pub fn presign_r2_multipart_abort(
    env: &Env,
    media_key: &str,
    upload_id: &str,
    expires_secs: u32,
) -> std::result::Result<String, String> {
    build_r2_presigned_url_with_query(
        env,
        "DELETE",
        media_key,
        expires_secs,
        &[("uploadId", upload_id)],
    )
}
