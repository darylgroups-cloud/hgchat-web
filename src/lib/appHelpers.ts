import React from "react";
import { Video } from "lucide-react";
import { E2EE_FILE_PREFIX, E2EE_FILE_PREFIX_V2, E2EE_TEXT_PREFIX, E2EE_TEXT_PREFIX_V2, E2EE_TEXT_PREFIX_V3 } from "./e2ee";
import { ChatMessage } from "../types/chat";

export function getWsBaseUrl(): string {
  const fallbackOrigin =
    window.location.origin === "https://localhost"
      ? "https://hgchat.darylgroups.workers.dev"
      : window.location.origin;
  const apiBase = (import.meta.env.VITE_API_BASE as string | undefined) || fallbackOrigin;
  return apiBase.replace(/^http/, "ws");
}

export function formatTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

export function formatMessagePreview(msg: Pick<ChatMessage, "content" | "msg_type">): string {
  if (!msg?.content) return "";
  if (msg.content.startsWith(E2EE_FILE_PREFIX) || msg.content.startsWith(E2EE_FILE_PREFIX_V2)) {
    if (msg.msg_type === "image") return "[Hình ảnh mã hóa E2EE]";
    if (msg.msg_type === "audio") return "[Tin nhắn thoại E2EE]";
    if (msg.msg_type === "video") return "[Video mã hóa E2EE]";
    return "[Tệp đính kèm E2EE]";
  }
  if (msg.content.startsWith(E2EE_TEXT_PREFIX) || (msg.content.startsWith(E2EE_TEXT_PREFIX_V3) || msg.content.startsWith(E2EE_TEXT_PREFIX_V2))) {
    return "[Tin nhắn mã hóa E2EE]";
  }
  return msg.content;
}

export function parseCallRecord(raw: string, isMine: boolean): {
  title: string;
  sub: string;
  video: boolean;
  isMissedStyle: boolean;
} {
  let status = "ended";
  let video = false;
  let durationSec = 0;
  try {
    const obj = JSON.parse(raw);
    status = String(obj.status || "ended");
    video = Boolean(obj.video);
    durationSec = Number(obj.duration_sec || 0);
  } catch {}
  const kindLabel = video ? "Cuộc gọi video" : "Cuộc gọi thoại";
  const mm = String(Math.floor(durationSec / 60)).padStart(2, "0");
  const ss = String(durationSec % 60).padStart(2, "0");
  if (status === "ended" && durationSec > 0) {
    return { title: kindLabel, sub: `${mm}:${ss}`, video, isMissedStyle: false };
  }
  if (status === "missed") {
    return {
      title: isMine ? "Đã hủy cuộc gọi" : "Cuộc gọi nhỡ",
      sub: video ? "Video" : "Thoại",
      video,
      isMissedStyle: !isMine,
    };
  }
  if (status === "declined") {
    return {
      title: isMine ? "Đã từ chối cuộc gọi" : "Người nhận đã từ chối",
      sub: video ? "Video" : "Thoại",
      video,
      isMissedStyle: true,
    };
  }
  if (status === "busy") {
    return {
      title: isMine ? "Cuộc gọi nhỡ (Đang bận)" : "Người nhận đang bận",
      sub: video ? "Video" : "Thoại",
      video,
      isMissedStyle: true,
    };
  }
  return { title: kindLabel, sub: "Đã kết thúc", video, isMissedStyle: false };
}

export function notifyAndroidCallCleanup(chatId?: string, callId?: string) {
  try {
    const bridge = (window as unknown as {
      HgAndroid?: {
        dismissIncomingCall?: (cid: string, call: string) => void;
        setCallForegroundState?: (
          active: boolean,
          video: boolean,
          cid: string,
          call: string,
          peer: string
        ) => void;
      };
    }).HgAndroid;
    bridge?.dismissIncomingCall?.(chatId || "", callId || "");
    bridge?.setCallForegroundState?.(false, false, chatId || "", callId || "", "");
  } catch {}
}
