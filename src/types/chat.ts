export interface UserProfile {
  id: string;
  email: string;
  username: string;
  display_name: string;
  avatar_url: string;
  bio: string;
  last_seen: number;
  two_fa_enabled: number;
}

export interface UserSettings {
  user_id: string;
  default_retention_days: number;
  who_can_message: string;
  who_can_call: string;
  hide_online_status: number;
}

export interface DeviceSession {
  id: string;
  raw_device_id?: string;
  device_name: string;
  is_2fa_verified: number;
  last_active: number;
  ip_info?: string;
}

export interface BlockedUserItem {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string;
  reason?: string;
  created_at: number;
}

export interface ContactItem {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string;
  bio: string;
  nickname: string;
  last_seen: number;
  online: boolean;
  status?: string;
}

export interface ChatRoomItem {
  id: string;
  chat_type: "direct" | "group" | "channel";
  title: string;
  description: string;
  retention_days: number;
  invite_code: string;
  created_by: string;
  created_at: number;
  unread_count?: number;
  peer_user_id?: string;
  peer_online?: boolean;
}

export interface ChatMessage {
  id: string;
  chat_id: string;
  sender_id: string;
  reply_to_id: string;
  content: string;
  msg_type: string;
  media_key: string;
  reactions_json: string;
  is_pinned: number;
  edited_at: number;
  expires_at: number;
  created_at: number;
}

export interface ChatMemberItem {
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  last_read_msg_id: string;
}
