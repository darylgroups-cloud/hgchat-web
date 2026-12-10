use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserRow {
    pub id: String,
    pub email: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: String,
    pub bio: String,
    pub last_seen: i64,
    pub is_disabled: i64,
    pub two_fa_secret: String,
    pub two_fa_enabled: i64,
    #[serde(default)]
    pub active_device_id: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserSettingsRow {
    pub user_id: String,
    pub default_retention_days: i64,
    pub who_can_message: String,
    pub who_can_call: String,
    pub hide_online_status: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatRow {
    pub id: String,
    pub chat_type: String,
    pub title: String,
    pub description: String,
    pub retention_days: i64,
    pub invite_code: String,
    pub created_by: String,
    pub created_at: i64,
    #[serde(default)]
    pub unread_count: i64,
    #[serde(default)]
    pub peer_user_id: String,
    #[serde(default)]
    pub peer_online: bool,
    #[serde(default)]
    pub last_message: String,
    #[serde(default)]
    pub last_msg_type: String,
    #[serde(default)]
    pub last_message_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageRow {
    pub id: String,
    pub chat_id: String,
    pub sender_id: String,
    pub reply_to_id: String,
    pub content: String,
    pub msg_type: String,
    pub media_key: String,
    pub reactions_json: String,
    pub is_pinned: i64,
    pub edited_at: i64,
    pub expires_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceRow {
    pub id: String,
    pub user_id: String,
    pub device_name: String,
    pub is_2fa_verified: i64,
    pub is_revoked: i64,
    pub last_active: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMemberInfo {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub role: String,
    pub last_read_msg_id: String,
    #[serde(default)]
    pub cleared_at: i64,
}

#[derive(Debug, Clone)]
pub struct AuthContext {
    pub user: UserRow,
    pub device_id: String,
    pub raw_device_id: String,
    pub requires_2fa: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactRow {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: String,
    pub bio: String,
    pub nickname: String,
    pub last_seen: i64,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveContactBody {
    pub contact_user_id: String,
    pub nickname: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AcceptContactBody {
    pub requester_id: String,
}

#[derive(Debug, Deserialize)]
pub struct PushSubscribeBody {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub device_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushSubscriptionRow {
    pub id: String,
    pub user_id: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Deserialize)]
pub struct RingCallBody {
    #[serde(default)]
    pub call_id: Option<String>,
    pub chat_id: String,
    pub video: Option<bool>,
    pub missed: Option<bool>,
    pub declined: Option<bool>,
    pub busy: Option<bool>,
    pub ended: Option<bool>,
    pub duration_sec: Option<u64>,
}
