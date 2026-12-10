import { inspectTextForMaliciousLinks } from "./lib/securityGuard";
import { KeepAlivePane } from "./components/KeepAlivePane";
import { forceStopAllCallAudio } from "./lib/callTones";
import { isNativeAndroidApk } from "./lib/push";
import { resolveActiveAuthToken } from "./lib/api";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MediaLightbox, MediaItem } from "./components/MediaLightbox";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  User,
} from "firebase/auth";
import {
  ArrowDown,
  Bell,
  CheckCheck,
  Copy,
  Download,
  Edit3,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  LogOut,
  MapPin,
  Menu,
  MessageSquare,
  Mic,
  Paperclip,
  Phone,
  PhoneCall,
  PhoneMissed,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Smile,
  Square,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  Video,
  X,
} from "lucide-react";
import { auth, loginWithGoogle } from "./lib/firebase";
import { apiFetch, clearPendingClaim, ensureSessionClaimed, getDeviceId, logoutSession, prepareNewSession } from "./lib/api";
import { resolvePrivateMediaView, uploadPrivateMedia } from "./lib/media";
import { clearE2eeMemory, computeChatSafetyFingerprint, decryptMessageForChat, E2EE_FILE_PREFIX, E2EE_FILE_PREFIX_V2, E2EE_TEXT_PREFIX, E2EE_TEXT_PREFIX_V2, E2EE_TEXT_PREFIX_V3, evictRoomKey, encryptMessageForChat, rotateRoomKeyForChat, forceResyncRoomKey, getOrCreateRoomKey, getRoomE2eeStatus, RoomE2eeStatus, trustChangedKeysForChat } from "./lib/e2ee";
import {
  cacheChats,
  cacheContacts,
  cacheMessages,
  clearOfflineCache,
  enqueueOfflineMessage,
  getCachedChats,
  getCachedContacts,
  getCachedMessages,
  getOutboxItems,
  clearCachedChatData,
  removeOutboxItem,
  requestPersistentStorage,
  upsertCachedMessage,
} from "./lib/offlineDb";
import {
  checkWebPushActive,
  isAppInstalledStandalone,
  isIosSafari,
  requestAllDevicePermissions,
  syncExistingPushSubscription,
  updateHomeScreenBadge,
} from "./lib/push";
import {
  ChatMemberItem,
  ChatMessage,
  ChatRoomItem,
  ContactItem,
  DeviceSession,
  UserProfile,
  UserSettings,
} from "./types/chat";
import { CallModal, CallSignalPacket } from "./features/call/CallModal";
import { HgOpcode, HgProtoSocket } from "./lib/hgProto";
import { SettingsModal } from "./features/settings/SettingsModal";
import { LegalModal } from "./components/LegalModal";

function getWsBaseUrl(): string {
  const fallbackOrigin =
    window.location.origin === "https://localhost"
      ? "https://hgchat.darylgroups.workers.dev"
      : window.location.origin;
  const apiBase = (import.meta.env.VITE_API_BASE as string | undefined) || fallbackOrigin;
  return apiBase.replace(/^http/, "ws");
}

function formatTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

function formatMessagePreview(msg: Pick<ChatMessage, "content" | "msg_type">): string {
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

function parseCallRecord(raw: string, isMine: boolean): {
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

function notifyAndroidCallCleanup(chatId?: string, callId?: string) {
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

const MediaAttachment: React.FC<{
  chatId: string;
  mediaKey: string;
  msgType: string;
  fallbackName: string;
}> = ({ chatId, mediaKey, msgType, fallbackName }) => {
  const isEncrypted = fallbackName.startsWith(E2EE_FILE_PREFIX) || fallbackName.startsWith(E2EE_FILE_PREFIX_V2);
  const [url, setUrl] = useState("");
  const [fileName, setFileName] = useState(isEncrypted ? "Đang giải mã tệp..." : fallbackName);
  const [loading, setLoading] = useState(false);
  const [errText, setErrText] = useState("");

  useEffect(() => {
    if (!mediaKey) return;
    let active = true;
    setLoading(true);
    setErrText("");
    resolvePrivateMediaView(mediaKey, chatId, isEncrypted ? fallbackName : undefined)
      .then((res) => {
        if (!active) return;
        setUrl(res.url);
        if (res.fileName) setFileName(res.fileName);
      })
      .catch((err) => {
        if (!active) return;
        setErrText(err instanceof Error ? err.message : "Tệp đã hết hạn hoặc không giải mã được");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [chatId, mediaKey, fallbackName, isEncrypted]);

  if (!mediaKey) return null;
  if (loading) {
    return (
      <div className="text-xs hg-text-muted italic py-1">
        {isEncrypted ? "Đang tải & giải mã E2EE..." : "Đang tải tệp đính kèm..."}
      </div>
    );
  }
  if (!url) {
    return <div className="text-xs text-rose-400 italic py-1">{errText || "Tệp đã hết hạn hoặc bị xóa"}</div>;
  }

  if (msgType === "image") {
    return (
      <div className="mt-1 space-y-1.5">
        <a
          href={/^(https?:|blob:)/i.test(url) ? url : "#"}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="block"
        >
          <img
            src={url}
            alt={fileName}
            loading="lazy"
            className="max-h-72 max-w-full rounded-xl border border-white/15 object-contain shadow-md"
          />
        </a>
        <a
          href={url}
          download={fileName}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-[11px] text-white/90 hover:border-indigo-400/60 transition"
        >
          <Download className="w-3 h-3" />
          <span className="truncate max-w-[180px]">Tải ảnh gốc ({fileName})</span>
        </a>
      </div>
    );
  }

  if (msgType === "video") {
    return (
      <div className="mt-1 space-y-1.5">
        <video
          controls
          playsInline
          src={url}
          className="max-h-72 max-w-full rounded-xl border border-white/15 bg-black shadow-md"
        />
        <a
          href={url}
          download={fileName}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-[11px] text-white/90 hover:border-indigo-400/60 transition"
        >
          <Download className="w-3 h-3" />
          <span className="truncate max-w-[180px]">Tải video ({fileName})</span>
        </a>
      </div>
    );
  }

  if (msgType === "audio") {
    return (
      <audio controls src={url} className="mt-1 max-w-[240px] sm:max-w-[280px] h-9" />
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      download={fileName}
      className="mt-1 flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-black/35 backdrop-blur-md border border-white/15 text-xs text-white hover:border-indigo-400/60 transition"
    >
      <FileText className="w-4 h-4 shrink-0 text-indigo-300" />
      <span className="truncate max-w-[190px]">{fileName}</span>
      <Download className="w-3.5 h-3.5 ml-auto shrink-0 opacity-80" />
    </a>
  );
};

export function App() {
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [nativeAndroidTok, setNativeAndroidTok] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const w = window as unknown as { __HG_NATIVE_TOKEN__?: string; HgAndroid?: { getAuthToken?: () => string } };
    return (
      (typeof w.__HG_NATIVE_TOKEN__ === "string" && w.__HG_NATIVE_TOKEN__.trim()) ||
      (typeof w.HgAndroid?.getAuthToken === "function" && String(w.HgAndroid.getAuthToken() || "").trim()) ||
      localStorage.getItem("hg_token") ||
      ""
    );
  });

  useEffect(() => {
    const syncNativeTok = () => {
      const w = window as unknown as { __HG_NATIVE_TOKEN__?: string; HgAndroid?: { getAuthToken?: () => string } };
      const t =
        (typeof w.__HG_NATIVE_TOKEN__ === "string" && w.__HG_NATIVE_TOKEN__.trim()) ||
        (typeof w.HgAndroid?.getAuthToken === "function" && String(w.HgAndroid.getAuthToken() || "").trim()) ||
        localStorage.getItem("hg_token") ||
        "";
      if (t) setNativeAndroidTok(t);
    };
    syncNativeTok();
    window.addEventListener("hg-native-token-ready", syncNativeTok);
    return () => window.removeEventListener("hg-native-token-ready", syncNativeTok);
  }, []);

  const hasActiveSession = Boolean(fbUser || (isNativeAndroidApk() && nativeAndroidTok));
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [emailInput, setEmailInput] = useState("");
  const [passInput, setPassInput] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const [me, setMe] = useState<UserProfile | null>(() => {
    try {
      const raw = localStorage.getItem("hg_cached_me");
      return raw ? (JSON.parse(raw) as UserProfile) : null;
    } catch {
      return null;
    }
  });
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [devices, setDevices] = useState<DeviceSession[]>([]);
  const [currentDeviceId, setCurrentDeviceId] = useState("");
  const [requires2FA, setRequires2FA] = useState(false);
  const [twoFaInput, setTwoFaInput] = useState("");

  const [pinLocked, setPinLocked] = useState(() => Boolean(localStorage.getItem("rg_lock_pin")));
  const [pinAttempt, setPinAttempt] = useState("");

  const [pushReady, setPushReady] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<"chats" | "groups" | "contacts">("chats");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(() => {
    const p = window.location.pathname;
    if (p.startsWith("/call/") || p.startsWith("/c/")) return false;
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("call") === "1" || sp.get("chat")) return false;
    } catch {}
    return true;
  });

  useEffect(() => {
    try {
      const p = window.location.pathname;
      const sp = new URLSearchParams(window.location.search);
      const isCallUrl = p.startsWith("/call/") || sp.get("call") === "1";
      const cid = p.startsWith("/call/") ? decodeURIComponent(p.slice(6)) : sp.get("chat") || "";
      if (isCallUrl && cid) {
        sessionStorage.setItem(
          "hg_pending_call",
          JSON.stringify({
            chatId: cid,
            callId: sp.get("cid") || "",
            video: sp.get("v") === "1" || sp.get("video") === "1",
            autoAnswer: sp.get("ans") === "1" || sp.get("auto_answer") === "1",
            isOutgoing: sp.get("out") === "1" || (!(sp.get("ans") === "1" || sp.get("auto_answer") === "1") && isCallUrl),
            ts: Date.now(),
          })
        );
      }
    } catch {}
  }, []);

  const [chats, setChats] = useState<ChatRoomItem[]>([]);
  const [lightboxState, setLightboxState] = useState<{ items: MediaItem[]; index: number } | null>(null);
  const callStateRef = useRef<any>(null);
  const [activeChatId, setActiveChatId] = useState<string>("");
  const [roomE2eeStatus, setRoomE2eeStatus] = useState<RoomE2eeStatus>("none");
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [safetyCode, setSafetyCode] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [members, setMembers] = useState<ChatMemberItem[]>([]);
  const [chatFilter, setChatFilter] = useState("");

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [incomingReqs, setIncomingReqs] = useState<ContactItem[]>([]);
  const [outgoingReqs, setOutgoingReqs] = useState<ContactItem[]>([]);
  const [userQuery, setUserQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);

  const [draftText, setDraftText] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [peerTypingName, setPeerTypingName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [loadingMoreMsgs, setLoadingMoreMsgs] = useState(false);
  const [hasMoreMsgs, setHasMoreMsgs] = useState(true);
  const [inAppBanner, setInAppBanner] = useState<{ title: string; body: string; chatId?: string; tab?: "contacts" } | null>(null);
  const [recording, setRecording] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showRoomDrawer, setShowRoomDrawer] = useState(false);
  const [roomDrawerTab, setRoomDrawerTab] = useState<"search" | "media" | "files" | "members">("media");
  const [roomSearchQuery, setRoomSearchQuery] = useState("");
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [legalTab, setLegalTab] = useState<"privacy" | "terms" | "tech" | null>(() => {
    const p = window.location.pathname;
    if (p === "/privacy") return "privacy";
    if (p === "/terms") return "terms";
    return null;
  });
  const [swipedChatId, setSwipedChatId] = useState("");
  const [selectedMsgId, setSelectedMsgId] = useState("");
  const [gpsEnabled, setGpsEnabled] = useState(() => localStorage.getItem("rg_gps_disabled") !== "1");
  const touchStartXRef = useRef(0);
  const longPressTimerRef = useRef<number | null>(null);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupType, setGroupType] = useState<"group" | "channel">("group");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [inviteCodeInput, setInviteCodeInput] = useState("");
  const [toast, setToast] = useState("");

  const [callState, setCallState] = useState<{
    callId?: string;
    chatId: string;
    chatTitle: string;
    video: boolean;
    isIncoming: boolean;
    autoAnswer: boolean;
    initialOffer: RTCSessionDescriptionInit | null;
  } | null>(null);
  const [callSignals, setCallSignals] = useState<CallSignalPacket[]>([]);
  const endedCallIdsRef = useRef<Set<string>>(new Set());
  const lastChatCallEndRef = useRef<Record<string, number>>({});
  const markCallEnded = useCallback((chatId?: string, callId?: string) => {
    if (callId) endedCallIdsRef.current.add(callId);
    if (chatId) lastChatCallEndRef.current[chatId] = Date.now();
  }, []);
  const isStaleCall = useCallback((chatId?: string, callId?: string) => {
    if (callId && endedCallIdsRef.current.has(callId)) return true;
    const elapsed = chatId ? Date.now() - (lastChatCallEndRef.current[chatId] || 0) : Infinity;
    if (!callId && elapsed < 35000) return true;
    if (elapsed < 6000) return true;
    return false;
  }, []);

  const decryptChatMessage = useCallback(async (chatId: string, msg: ChatMessage): Promise<ChatMessage> => {
    if (!msg?.content || (!msg.content.startsWith(E2EE_TEXT_PREFIX) && !(msg.content.startsWith(E2EE_TEXT_PREFIX_V3) || msg.content.startsWith(E2EE_TEXT_PREFIX_V2)))) return msg;
    const plain = await decryptMessageForChat(chatId, msg.content);
    return { ...msg, content: plain };
  }, []);

  useEffect(() => {
    const syncUnreadBadge = () => {
      try {
        const total = Array.isArray(chats)
          ? chats.reduce((acc: number, c: any) => acc + (c.id === activeChatId ? 0 : Number(c.unread_count || 0)), 0)
          : 0;
        if ("setAppBadge" in navigator) {
          if (total > 0) (navigator as any).setAppBadge(total).catch(() => {});
          else (navigator as any).clearAppBadge?.().catch(() => {});
        }
        navigator.serviceWorker?.controller?.postMessage({ type: "SET_BADGE", count: total });
      } catch {}
    };
    syncUnreadBadge();
  }, [chats, activeChatId]);

  useEffect(() => {
    const syncFreshToken = () => {
      try {
        auth?.currentUser?.getIdToken(true).then((tok: string) => {
          if (tok) (window as any).HgAndroid?.setAuthToken?.(tok);
        }).catch(() => {});
      } catch {}
    };
    syncFreshToken();
    const timer = window.setInterval(syncFreshToken, 40 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === "visible") syncFreshToken(); };
    document.addEventListener("visibilitychange", onVis);

    callStateRef.current = callState;
    (window as any).__hgHandleBack = () => {
      if (lightboxState) { setLightboxState(null); return "handled"; }
      if (callState) return "handled";
      if (showSettings) { setShowSettings(false); return "handled"; }
      if (showNewGroup) { setShowNewGroup(false); return "handled"; }
      if (!mobileMenuOpen) {
        setActiveChatId("");
        setMobileMenuOpen(true);
        return "handled";
      }
      if (sidebarTab === "contacts" || sidebarTab === "groups" || window.location.pathname === "/contacts" || window.location.pathname === "/groups") {
        setSidebarTab("chats");
        return "handled";
      }
      return "exit";
    };

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      delete (window as any).__hgHandleBack;
    };
  }, [callState, activeChatId, lightboxState, showSettings, showNewGroup, mobileMenuOpen, sidebarTab]);

  const chatWsRef = useRef<HgProtoSocket | null>(null);
  const inboxWsRef = useRef<HgProtoSocket | null>(null);
  const sigSeqRef = useRef(1);
  const msgEndRef = useRef<HTMLDivElement | null>(null);
  const msgListRef = useRef<HTMLDivElement | null>(null);
  const skipAutoScrollRef = useRef(false);
  const bannerTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const typingTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (pinLocked || !me) return;
    if (callState && callState.chatTitle === "Cuộc gọi đến") {
      const found = chats.find((c) => c.id === callState.chatId);
      if (found) {
        setCallState((prev) => (prev ? { ...prev, chatTitle: found.title } : prev));
      }
    }
    try {
      const raw = sessionStorage.getItem("hg_pending_call");
      if (!raw) return;
      sessionStorage.removeItem("hg_pending_call");
      const p = JSON.parse(raw) as {
        chatId?: string;
        callId?: string;
        video?: boolean;
        autoAnswer?: boolean;
        isOutgoing?: boolean;
        ts?: number;
      };
      if (!p.chatId || Date.now() - Number(p.ts || 0) > 60_000) return;
      if (isStaleCall(p.chatId, p.callId)) return;
      const found = chats.find((c) => c.id === p.chatId);
      setSidebarTab("chats");
      setMobileMenuOpen(false);
      setActiveChatId(p.chatId);
      const outgoing = Boolean(p.isOutgoing);
      const resolvedCallId = p.callId || (outgoing ? `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` : "");
      setCallState((prev) => ({
        callId: resolvedCallId || prev?.callId || "",
        chatId: p.chatId!,
        chatTitle: found?.title || prev?.chatTitle || (outgoing ? "Đang gọi..." : "Cuộc gọi đến"),
        video: p.video !== undefined ? Boolean(p.video) : Boolean(prev?.video),
        isIncoming: !outgoing,
        autoAnswer: outgoing ? false : Boolean(p.autoAnswer) || Boolean(prev?.autoAnswer),
        initialOffer: !outgoing && prev && prev.chatId === p.chatId ? prev.initialOffer : null,
      }));
      if (outgoing) {
        const isGrp = Boolean(found && found.chat_type !== "direct");
        apiFetch("/api/calls/ring", {
          method: "POST",
          body: JSON.stringify({
            chat_id: p.chatId,
            call_id: resolvedCallId,
            video: Boolean(p.video),
            is_group: isGrp,
            chat_title: found?.title || "",
          }),
        }).catch(() => {});
        apiFetch("/api/realtime/notify", {
          method: "POST",
          body: JSON.stringify({
            chat_id: p.chatId,
            call_id: resolvedCallId,
            event: "incoming_call",
            video: Boolean(p.video),
            is_group: isGrp,
            chat_title: found?.title || "",
          }),
        }).catch(() => {});
      }
    } catch {}
  }, [pinLocked, me, chats, callState, isStaleCall]);

  const openedDirectChatRef = useRef<ChatRoomItem | null>(null);
  const activeChat = useMemo(
    () =>
      chats.find((c) => c.id === activeChatId) ||
      (openedDirectChatRef.current?.id === activeChatId ? openedDirectChatRef.current : null),
    [chats, activeChatId]
  );
  const activeChatIdRef = useRef(activeChatId);
  const mobileMenuOpenRef = useRef(mobileMenuOpen);
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const activeChatTitleRef = useRef(activeChat?.title || "");
  const loadChatsRef = useRef<() => Promise<unknown>>(async () => []);
  const loadContactsRef = useRef<() => Promise<void>>(async () => {});
  const showNoticeRef = useRef<(text: string) => void>(() => {});
  const triggerInAppBannerRef = useRef<(info: { title: string; body: string; chatId?: string; tab?: "contacts" }) => void>(() => {});

  const showNotice = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => {
      setToast((prev) => (prev === text ? "" : prev));
    }, 3500);
  }, []);

  const triggerInAppBanner = useCallback(
    (payload: { title: string; body: string; chatId?: string; tab?: "contacts" }) => {
      setInAppBanner(payload);
      if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = window.setTimeout(() => setInAppBanner(null), 6000);
    },
    []
  );

  const loadMe = useCallback(async () => {
    const res = await apiFetch<{
      user: UserProfile;
      settings: UserSettings | null;
      requires_2fa: boolean;
      current_device_id: string;
      devices: DeviceSession[];
    }>("/api/me");
    setMe(res.user);
    try {
      localStorage.setItem("hg_cached_me", JSON.stringify(res.user));
    } catch {}
    setSettings(res.settings);
    setRequires2FA(res.requires_2fa);
    setCurrentDeviceId(res.current_device_id);
    setDevices(res.devices || []);
  }, []);

  const loadChats = useCallback(async () => {
    try {
      const res = await apiFetch<{ chats: ChatRoomItem[] }>("/api/chats");
      let list = res.chats || [];
      const pendingOpen = openedDirectChatRef.current;
      if (pendingOpen && pendingOpen.id === activeChatIdRef.current && !list.some((c) => c.id === pendingOpen.id)) {
        list = [pendingOpen, ...list];
      } else if (pendingOpen && list.some((c) => c.id === pendingOpen.id)) {
        openedDirectChatRef.current = null;
      }
      setChats(list);
      cacheChats(list).catch(() => {});
      const totalUnread = list.reduce((sum, c) => sum + (c.unread_count || 0), 0);
      updateHomeScreenBadge(totalUnread);
      return list;
    } catch (err) {
      const cached = await getCachedChats();
      if (cached.length > 0) {
        setChats(cached);
        return cached;
      }
      throw err;
    }
  }, []);

  const loadContacts = useCallback(async () => {
    try {
      const res = await apiFetch<{
        contacts: ContactItem[];
        incoming_requests: ContactItem[];
        outgoing_requests: ContactItem[];
      }>("/api/contacts");
      const list = res.contacts || [];
      setContacts(list);
      setIncomingReqs(res.incoming_requests || []);
      setOutgoingReqs(res.outgoing_requests || []);
      cacheContacts(list).catch(() => {});
    } catch (err) {
      const cached = await getCachedContacts();
      if (cached.length > 0) {
        setContacts(cached);
        return;
      }
      throw err;
    }
  }, []);

  const loadChatDetail = useCallback(async (chatId: string) => {
    if (!chatId) return;
    const cachedMsgs = await getCachedMessages(chatId);
    if (cachedMsgs.length > 0) {
      skipAutoScrollRef.current = false;
      setHasMoreMsgs(cachedMsgs.length >= 80);
      const decryptedCached = await Promise.all(cachedMsgs.map((m) => decryptChatMessage(chatId, m)));
      setMessages(decryptedCached);
    }
    const [msgRes, memRes] = await Promise.all([
      apiFetch<{ messages: ChatMessage[] }>(`/api/chats/${chatId}/messages`),
      apiFetch<{ members: ChatMemberItem[] }>(`/api/chats/${chatId}/members`),
    ]);
    const memberList = memRes.members || [];
    setMembers(memberList);

    const memberIds = memberList.map((m) => m.user_id).filter(Boolean);
    await getOrCreateRoomKey(chatId, memberIds);
    const nextE2eeStatus = getRoomE2eeStatus(chatId);
    setRoomE2eeStatus(nextE2eeStatus);
    if (nextE2eeStatus !== "verified" && memberIds.length > 1) {
      const sock = chatWsRef.current;
      if (sock && sock.ws && sock.ws.readyState === WebSocket.OPEN) {
        sock.send(HgOpcode.MSG_BIN, { type: "e2ee_key_request", chat_id: chatId });
      }
    }

    const decryptedList = await Promise.all(
      (msgRes.messages || []).map((m) => decryptChatMessage(chatId, m))
    );
    const outbox = await getOutboxItems();
    const pendingForChat: ChatMessage[] = outbox
      .filter((o) => o.chat_id === chatId)
      .map((o) => ({
        id: o.client_msg_id,
        chat_id: o.chat_id,
        sender_id: o.sender_id,
        reply_to_id: o.reply_to_id,
        content: o.content,
        msg_type: o.msg_type,
        media_key: o.media_key,
        reactions_json: "{}",
        is_pinned: 0,
        edited_at: 0,
        expires_at: 0,
        created_at: o.created_at,
      }));
    skipAutoScrollRef.current = false;
    setHasMoreMsgs(decryptedList.length >= 80);
    setMessages([...decryptedList, ...pendingForChat]);
    cacheMessages(chatId, decryptedList).catch(() => {});
    if (decryptedList.length > 0) {
      const lastId = decryptedList[decryptedList.length - 1].id;
      apiFetch(`/api/chats/${chatId}/read`, {
        method: "POST",
        body: JSON.stringify({ last_read_msg_id: lastId }),
      })
        .then(() => {
          if (me?.id) {
            chatWsRef.current?.send(HgOpcode.MSG_BIN, { type: "read_receipt", user_id: me.id, last_read_msg_id: lastId });
          }
        })
        .catch(() => {});
    }
  }, [me?.id, decryptChatMessage]);

  const loadOlderMessages = useCallback(async () => {
    if (!activeChatId || loadingMoreMsgs || !hasMoreMsgs || messages.length === 0) return;
    const oldest = messages[0];
    if (!oldest?.created_at) return;
    setLoadingMoreMsgs(true);
    const container = msgListRef.current;
    const prevScrollHeight = container ? container.scrollHeight : 0;
    const prevScrollTop = container ? container.scrollTop : 0;
    try {
      const res = await apiFetch<{ messages: ChatMessage[] }>(
        `/api/chats/${activeChatId}/messages?before=${encodeURIComponent(String(oldest.created_at))}`
      );
      const rawOlder = res.messages || [];
      if (rawOlder.length < 80) setHasMoreMsgs(false);
      if (rawOlder.length > 0) {
        const older = await Promise.all(rawOlder.map((m) => decryptChatMessage(activeChatId, m)));
        if (older.length > 1 && older[0].created_at > older[older.length - 1].created_at) older.reverse();
        cacheMessages(activeChatId, older).catch(() => {});
        skipAutoScrollRef.current = true;
        setMessages((prev) => {
          const seenIds = new Set(prev.map((m) => m.id));
          return [...older.filter((m) => !seenIds.has(m.id)), ...prev];
        });
        window.requestAnimationFrame(() => {
          if (container) {
            container.scrollTop = prevScrollTop + (container.scrollHeight - prevScrollHeight);
          }
        });
      }
    } catch {
    } finally {
      setLoadingMoreMsgs(false);
    }
  }, [activeChatId, loadingMoreMsgs, hasMoreMsgs, messages, decryptChatMessage]);

  useEffect(() => {
    Promise.all([getCachedChats(), getCachedContacts()])
      .then(([cachedChats, cachedContacts]) => {
        if (cachedChats.length > 0) setChats((prev) => (prev.length > 0 ? prev : cachedChats));
        if (cachedContacts.length > 0) setContacts((prev) => (prev.length > 0 ? prev : cachedContacts));
      })
      .catch(() => {});
    const unsub = onAuthStateChanged(auth, (u) => {
      setFbUser(u);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const flushOfflineOutbox = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const queued = await getOutboxItems();
    if (queued.length === 0) return;
    for (const item of queued) {
      if (!item.local_id) continue;
      try {
        let wireContent = item.content;
        if (item.msg_type === "text" || item.msg_type === "location") {
          const enc = await encryptMessageForChat(item.chat_id, item.content);
          if (!enc.encrypted || (!enc.content.startsWith(E2EE_TEXT_PREFIX) && !(enc.content.startsWith(E2EE_TEXT_PREFIX_V3) || enc.content.startsWith(E2EE_TEXT_PREFIX_V2)))) {
            throw new Error("Chặn gửi tin nhắn ngoại tuyến chưa được mã hóa E2EE");
          }
          wireContent = enc.content;
        }
        const res = await apiFetch<{ message: ChatMessage }>(
          `/api/chats/${item.chat_id}/messages`,
          {
            method: "POST",
            body: JSON.stringify({
              content: wireContent,
              msg_type: item.msg_type,
              reply_to_id: item.reply_to_id || "",
              media_key: item.media_key || "",
            }),
          }
        );
        const displayMsg: ChatMessage = { ...res.message, content: item.content };
        await removeOutboxItem(item.local_id, item.client_msg_id);
        await upsertCachedMessage(displayMsg);
        if (item.chat_id === activeChatIdRef.current) {
          setMessages((prev) =>
            prev
              .filter((m) => m.id !== item.client_msg_id)
              .concat(prev.some((m) => m.id === displayMsg.id) ? [] : [displayMsg])
          );
        }
        apiFetch("/api/realtime/notify", {
          method: "POST",
          body: JSON.stringify({
            chat_id: item.chat_id,
            event: "new_message",
            message: res.message,
          }),
        }).catch(() => {});
      } catch {
        break;
      }
    }
    loadChats().catch(() => {});
  }, [loadChats]);

  useEffect(() => {
    if (!hasActiveSession) {
      if (authReady) {
        setMe(null);
        setChats([]);
        setContacts([]);
          try { localStorage.removeItem("hg_cached_me"); } catch {}
        clearE2eeMemory().catch(() => {});
        clearOfflineCache().catch(() => {});
      }
      return;
    }
    (async () => {
      const [cachedChats, cachedContacts] = await Promise.all([
        getCachedChats(),
        getCachedContacts(),
      ]);
      if (cachedChats.length > 0) setChats(cachedChats);
      if (cachedContacts.length > 0) setContacts(cachedContacts);
      requestPersistentStorage().catch(() => {});

      try {
        await ensureSessionClaimed();
        const [, loadedChats] = await Promise.all([
          loadMe(),
          loadChats(),
          loadContacts(),
        ]);
        flushOfflineOutbox().catch(() => {});

        const activePush = await checkWebPushActive();
        setPushReady(activePush);
        if (activePush) {
          syncExistingPushSubscription().catch(() => {});
        }

        const path = window.location.pathname;
        const params = new URLSearchParams(window.location.search);
        const paramTab = path === "/contacts" ? "contacts" : params.get("tab");
        const pathChat = path.startsWith("/c/") ? decodeURIComponent(path.slice(3)) : path.startsWith("/call/") ? decodeURIComponent(path.slice(6)) : "";
        const paramChat = pathChat || params.get("chat") || "";
        const paramCall = path.startsWith("/call/") || params.get("call") === "1";
        const paramVideo = params.get("v") === "1" || params.get("video") === "1";
        const paramAuto = params.get("ans") === "1" || params.get("auto_answer") === "1";
        const paramOutgoing = params.get("out") === "1" || (!paramAuto && path.startsWith("/call/"));
        const paramCallId =
          params.get("cid") ||
          (paramOutgoing ? `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` : "");

        if (path.startsWith("/join/")) {
          const code = decodeURIComponent(path.slice(6)).trim();
          if (code) setInviteCodeInput(code);
        } else if (paramTab === "contacts") {
          setSidebarTab("contacts");
          setMobileMenuOpen(true);
        } else if (paramChat) {
          setActiveChatId(paramChat);
          setMobileMenuOpen(false);
          if (paramCall) {
            const target = loadedChats.find((c) => c.id === paramChat);
            setCallState({
              callId: paramCallId,
              chatId: paramChat,
              chatTitle: target?.title || (paramOutgoing ? "Đang gọi..." : "Cuộc gọi đến"),
              video: paramVideo,
              isIncoming: !paramOutgoing,
              autoAnswer: paramAuto,
              initialOffer: null,
            });
            if (paramOutgoing) {
              const isGrp = Boolean(target && target.chat_type !== "direct");
              apiFetch("/api/calls/ring", {
                method: "POST",
                body: JSON.stringify({
                  chat_id: paramChat,
                  call_id: paramCallId,
                  video: paramVideo,
                  is_group: isGrp,
                  chat_title: target?.title || "",
                }),
              }).catch(() => {});
              apiFetch("/api/realtime/notify", {
                method: "POST",
                body: JSON.stringify({
                  chat_id: paramChat,
                  call_id: paramCallId,
                  event: "incoming_call",
                  video: paramVideo,
                  is_group: isGrp,
                  chat_title: target?.title || "",
                }),
              }).catch(() => {});
            }
          }
        }
        if (window.location.search || path.startsWith("/call/") || path.startsWith("/join/")) {
          window.history.replaceState({}, "", paramChat ? `/c/${encodeURIComponent(paramChat)}` : paramTab === "contacts" ? "/contacts" : "/");
        }
      } catch (err) {
        showNotice(err instanceof Error ? err.message : "Lỗi tải dữ liệu");
      }
    })();
  }, [authReady, hasActiveSession, loadMe, loadChats, loadContacts, showNotice, flushOfflineOutbox]);

  useEffect(() => {
    const onKeysRestored = () => {
      if (activeChatIdRef.current) {
        loadChatDetail(activeChatIdRef.current).catch(() => {});
      }
    };
    window.addEventListener("hg_e2ee_keys_updated", onKeysRestored);
    return () => window.removeEventListener("hg_e2ee_keys_updated", onKeysRestored);
  }, [loadChatDetail]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const handler = (ev: MessageEvent) => {
      const data = ev.data || {};
      if (data.type === "OPEN_CONTACTS" || data.type === "FRIEND_EVENT_PUSH") {
        loadContacts().catch(() => {});
        if (data.type === "OPEN_CONTACTS") {
          setSidebarTab("contacts");
          setMobileMenuOpen(true);
        } else {
          triggerInAppBanner({ title: data.title || "Danh bạ HG CHAT", body: data.body || "Có cập nhật lời mời kết bạn", tab: "contacts" });
        }
      } else if (data.type === "NEW_MSG_PUSH" && data.chatId) {
        loadChats().catch(() => {});
        if (data.chatId !== activeChatId || mobileMenuOpen) {
          triggerInAppBanner({ title: data.title || "Tin nhắn mới", body: data.body || "Bạn có tin nhắn mới", chatId: data.chatId });
        }
      } else if (data.type === "OPEN_CHAT" && data.chatId) {
        setActiveChatId(data.chatId);
        setMobileMenuOpen(false);
      } else if (data.type === "INCOMING_CALL_PUSH" && data.chatId) {
        if (isStaleCall(data.chatId, data.callId)) return;
        if (callStateRef.current && callStateRef.current.chatId !== data.chatId) {
          return;
        }
        try {
          sessionStorage.setItem(
            "hg_pending_call",
            JSON.stringify({
              chatId: data.chatId,
              callId: data.callId || "",
              video: Boolean(data.video),
              autoAnswer: Boolean(data.autoAnswer),
              ts: Date.now(),
            })
          );
        } catch {}
        setSidebarTab("chats");
        setActiveChatId(data.chatId);
        setMobileMenuOpen(false);
        setCallState((prev) => ({
          callId: data.callId || prev?.callId || "",
          chatId: data.chatId,
          chatTitle: prev && prev.chatId === data.chatId ? prev.chatTitle : "Cuộc gọi đến",
          video: data.video !== undefined ? Boolean(data.video) : Boolean(prev?.video),
          isIncoming: true,
          autoAnswer: Boolean(data.autoAnswer) || Boolean(prev?.autoAnswer),
          initialOffer: prev && prev.chatId === data.chatId ? prev.initialOffer : null,
        }));
      }
    };
    const winHandler = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      handler(ev);
    };
    (window as unknown as Record<string, unknown>).__hgAcceptCall = (chatId: string, video = false, callId = "") => {
      if (!chatId) return;
      delete (window as unknown as Record<string, unknown>).__hgPendingCall;
      try { sessionStorage.removeItem("hg_pending_call"); } catch {}
      setSidebarTab("chats");
      setActiveChatId(chatId);
      setMobileMenuOpen(false);
      setCallState((prev) => ({
        callId: callId || prev?.callId || "",
        chatId,
        chatTitle: prev && prev.chatId === chatId ? prev.chatTitle : "Cuộc gọi đến",
        video: Boolean(video) || Boolean(prev?.video),
        isIncoming: true,
        autoAnswer: true,
        initialOffer: prev && prev.chatId === chatId ? prev.initialOffer : null,
      }));
    };
    const pending = (window as unknown as { __hgPendingCall?: { chatId?: string; callId?: string; video?: boolean } }).__hgPendingCall;
    if (pending?.chatId && hasActiveSession && !requires2FA) {
      const fn = (window as unknown as { __hgAcceptCall?: (c: string, v?: boolean, id?: string) => void }).__hgAcceptCall;
      fn?.(pending.chatId, Boolean(pending.video), pending.callId || "");
    }
    navigator.serviceWorker?.addEventListener("message", handler);
    window.addEventListener("message", winHandler);
    return () => {
      navigator.serviceWorker?.removeEventListener("message", handler);
      window.removeEventListener("message", winHandler);
      delete (window as unknown as Record<string, unknown>).__hgAcceptCall;
    };
  }, [hasActiveSession, requires2FA, loadContacts, loadChats, activeChatId, mobileMenuOpen, triggerInAppBanner, isStaleCall]);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    mobileMenuOpenRef.current = mobileMenuOpen;
    activeChatTitleRef.current = activeChat?.title || "";
    loadChatsRef.current = loadChats;
    loadContactsRef.current = loadContacts;
    showNoticeRef.current = showNotice;
    triggerInAppBannerRef.current = triggerInAppBanner;
  }, [activeChatId, mobileMenuOpen, activeChat?.title, loadChats, loadContacts, showNotice, triggerInAppBanner]);

  useEffect(() => {
    if (!hasActiveSession || requires2FA || !me?.id) return;
    let cancelled = false;
    let retryTimer: number | null = null;

    const connectInbox = async () => {
      try {
        await ensureSessionClaimed();
        const token = await resolveActiveAuthToken();
        if (!token || cancelled) return;
        try { (window as unknown as { HgAndroid?: { setAuthToken?: (t: string) => void } }).HgAndroid?.setAuthToken?.(token); } catch {}
        if (cancelled) return;
        const sock = new HgProtoSocket(
          `${getWsBaseUrl()}/ws/inbox?uid=${encodeURIComponent(me.id)}&device_id=${encodeURIComponent(getDeviceId())}`,
          async (pkt) => {
            if (pkt.type === "e2ee_key_rotation" && pkt.chat_id) {
              rotateRoomKeyForChat(pkt.chat_id)
                .then(() => {
                  if (pkt.chat_id === activeChatIdRef.current) {
                    setRoomE2eeStatus(getRoomE2eeStatus(pkt.chat_id));
                  }
                })
                .catch(() => {});
              return;
            }
            if (pkt.type === "e2ee_key_request" && pkt.chat_id && pkt.sender_id !== me.id) {
              getOrCreateRoomKey(pkt.chat_id).catch(() => {});
              return;
            }
            if (pkt.type !== "inbox_event") return;
            if (pkt.event === "new_message") {
              loadChatsRef.current().catch(() => {});
              const curChat = activeChatIdRef.current;
              let resolvedMsg: ChatMessage | null = pkt.message || null;
              if (resolvedMsg && pkt.chat_id) {
                resolvedMsg = await decryptChatMessage(pkt.chat_id, resolvedMsg);
                upsertCachedMessage(resolvedMsg).catch(() => {});
              }
              if (pkt.chat_id === curChat && resolvedMsg) {
                setMessages((prev) =>
                  prev.some((m) => m.id === resolvedMsg!.id) ? prev : [...prev, resolvedMsg!]
                );
              }
              if (pkt.chat_id && (pkt.chat_id !== curChat || mobileMenuOpenRef.current)) {
                const previewBody =
                  resolvedMsg?.msg_type === "call"
                    ? parseCallRecord(String(resolvedMsg?.content || ""), false).title
                    : resolvedMsg
                    ? formatMessagePreview(resolvedMsg) || "Đã gửi một tệp đính kèm"
                    : "Bạn có tin nhắn mới";
                triggerInAppBannerRef.current({
                  title: pkt.sender_name || "Tin nhắn mới",
                  body: previewBody,
                  chatId: pkt.chat_id,
                });
              }
            } else if (pkt.event === "incoming_call" && pkt.chat_id) {
              if (isStaleCall(pkt.chat_id, pkt.call_id)) return;
              if (callStateRef.current && callStateRef.current.chatId !== pkt.chat_id) {
                apiFetch("/api/calls/ring", {
                  method: "POST",
                  body: JSON.stringify({ chat_id: pkt.chat_id, call_id: pkt.call_id, video: Boolean(pkt.video), busy: true }),
                }).catch(() => {});
                showNoticeRef.current(`${pkt.sender_name || "Ai đó"} đang gọi nhưng bạn đang bận`);
                return;
              }
              setActiveChatId(pkt.chat_id);
              setMobileMenuOpen(false);
              setCallState((prev) =>
                prev
                  ? prev
                  : {
                      callId: pkt.call_id || "",
                      chatId: pkt.chat_id,
                      chatTitle: pkt.sender_name || "Cuộc gọi đến",
                      video: Boolean(pkt.video),
                      isIncoming: true,
                      autoAnswer: false,
                      initialOffer: null,
                    }
              );
            } else if ((pkt.event === "call_busy" || pkt.event === "call_declined" || pkt.event === "call_ended") && pkt.chat_id) {
              const targetChat = chatsRef.current.find((c) => c.id === pkt.chat_id);
              const isGroupCall = pkt.is_group === "1" || Boolean(targetChat && targetChat.chat_type !== "direct");
              if (isGroupCall) {
                if (pkt.event === "call_declined" && pkt.sender_name) {
                  showNoticeRef.current(`${pkt.sender_name} đã từ chối cuộc gọi nhóm`);
                }
                return;
              }
              const hadCall = callStateRef.current && callStateRef.current.chatId === pkt.chat_id;
              const resolvedCallId = pkt.call_id || callStateRef.current?.callId;
              markCallEnded(pkt.chat_id, resolvedCallId);
              notifyAndroidCallCleanup(pkt.chat_id, resolvedCallId);
              setCallState((prev) => (prev && prev.chatId === pkt.chat_id ? null : prev));
              if (hadCall) setCallSignals([]);
              const who = pkt.sender_name || "Người nhận";
              if (pkt.event === "call_busy") showNoticeRef.current(`${who} hiện đang bận`);
              else if (pkt.event === "call_declined") { forceStopAllCallAudio(); showNoticeRef.current(`${who} đã từ chối cuộc gọi`); }
              else if (hadCall) showNoticeRef.current("Cuộc gọi đã kết thúc");
            } else if (
              pkt.event === "friend_request" ||
              pkt.event === "friend_accepted" ||
              pkt.event === "friend_updated"
            ) {
              loadContactsRef.current().catch(() => {});
              loadChatsRef.current().catch(() => {});
              if (pkt.event === "friend_request") {
                triggerInAppBannerRef.current({ title: "Lời mời kết bạn", body: `${pkt.sender_name || "Ai đó"} đã gửi lời mời kết bạn`, tab: "contacts" });
              } else if (pkt.event === "friend_accepted") {
                triggerInAppBannerRef.current({ title: "Kết bạn thành công", body: `${pkt.sender_name || "Bạn mới"} đã đồng ý kết bạn`, tab: "contacts" });
              }
            }
          },
          () => {
            if (!cancelled) {
              retryTimer = window.setTimeout(connectInbox, 1200);
            }
          }
        , async () => { const t = await resolveActiveAuthToken(); return t ? { type: "auth", token: t, device_id: getDeviceId() } : null; });
        inboxWsRef.current = sock;
      } catch {}
    };

    connectInbox();
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      inboxWsRef.current?.close();
    };
  }, [hasActiveSession, requires2FA, me?.id, decryptChatMessage, isStaleCall, markCallEnded]);

  useEffect(() => {
    setShowEmojiPicker(false);
    setRoomSearchQuery("");
    setShowScrollDown(false);
    if (!hasActiveSession || !activeChatId || requires2FA) {
      setMessages([]);
      setRoomE2eeStatus("none");
      setShowRoomDrawer(false);
      return;
    }
    setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
    loadChatDetail(activeChatId).catch(() => {});
    loadChats().catch(() => {});

    let cancelled = false;
    let retryTimer: number | null = null;

    const connectRoom = async () => {
      try {
        await ensureSessionClaimed();
        const token = await resolveActiveAuthToken();
        if (!token || cancelled) return;
        const sock = new HgProtoSocket(
          `${getWsBaseUrl()}/ws/chat/${encodeURIComponent(activeChatId)}`,
          async (pkt) => {
            if (pkt.type === "chat_message" && pkt.message) {
              const decMsg = await decryptChatMessage(activeChatId, pkt.message);
              upsertCachedMessage(decMsg).catch(() => {});
              setMessages((prev) =>
                prev.some((m) => m.id === decMsg.id) ? prev : [...prev, decMsg]
              );
              loadChats().catch(() => {});
              if (decMsg.sender_id !== me?.id) {
                apiFetch(`/api/chats/${activeChatId}/read`, {
                  method: "POST",
                  body: JSON.stringify({ last_read_msg_id: decMsg.id }),
                })
                  .then(() => {
                    if (me?.id) {
                      chatWsRef.current?.send(HgOpcode.MSG_BIN, { type: "read_receipt", user_id: me.id, last_read_msg_id: decMsg.id });
                    }
                  })
                  .catch(() => {});
              }
            } else if (pkt.type === "message_edited" && pkt.message) {
              const decMsg = await decryptChatMessage(activeChatId, pkt.message);
              upsertCachedMessage(decMsg).catch(() => {});
              setMessages((prev) =>
                prev.map((m) => (m.id === decMsg.id ? decMsg : m))
              );
            } else if (pkt.type === "message_deleted" && pkt.msg_id) {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== pkt.msg_id) return m;
                  const nextMsg = { ...m, msg_type: "revoked", content: "Tin nhắn đã được thu hồi", media_key: "" };
                  upsertCachedMessage(nextMsg).catch(() => {});
                  return nextMsg;
                })
              );
            } else if (pkt.type === "message_pinned" && pkt.msg_id) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === pkt.msg_id ? { ...m, is_pinned: pkt.is_pinned } : m
                )
              );
            } else if (pkt.type === "message_reacted" && pkt.msg_id) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === pkt.msg_id ? { ...m, reactions_json: pkt.reactions_json } : m
                )
              );
            } else if (pkt.type === "read_receipt" && pkt.user_id && pkt.last_read_msg_id) {
              setMembers((prev) =>
                prev.map((mem) =>
                  mem.user_id === pkt.user_id ? { ...mem, last_read_msg_id: pkt.last_read_msg_id } : mem
                )
              );
            } else if (pkt.type === "typing" && pkt.user_id !== me?.id) {
              setPeerTypingName(pkt.display_name || "Đang nhập...");
              if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
              typingTimerRef.current = window.setTimeout(() => setPeerTypingName(""), 2500);
            } else if (pkt.type === "e2ee_key_request" && pkt.sender_id !== me?.id) {
              forceResyncRoomKey(activeChatId)
                .then((ok) => {
                  if (ok) {
                    setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
                    sock.send(HgOpcode.MSG_BIN, { type: "e2ee_key_updated", chat_id: activeChatId });
                  }
                })
                .catch(() => {});
            } else if (pkt.type === "e2ee_key_updated" && pkt.sender_id !== me?.id) {
              loadChatDetail(activeChatId).catch(() => {});
            } else if (pkt.type === "e2ee_key_rotation" && pkt.chat_id) {
              const rotChatId = String(pkt.chat_id);
              rotateRoomKeyForChat(rotChatId)
                .then((ok) => {
                  if (ok && rotChatId === activeChatId) {
                    setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
                    loadChatDetail(activeChatId).catch(() => {});
                  }
                  if (ok) {
                    sock.send(HgOpcode.MSG_BIN, { type: "e2ee_key_updated", chat_id: rotChatId });
                  }
                })
                .catch(() => {});
            } else if (
              typeof pkt.type === "string" &&
              (pkt.type.startsWith("webrtc_") || pkt.type.startsWith("sfu_") || pkt.type === "call_declined") &&
              pkt.sender_id !== me?.id
            ) {
              const sigChatId = (pkt.chat_id as string) || activeChatId;
              const sigCallId = (pkt.call_id as string) || "";
              if (pkt.type === "webrtc_hangup" || pkt.type === "call_declined" || pkt.type === "webrtc_busy") {
                const targetChat = chatsRef.current.find((c) => c.id === sigChatId);
                const isGroupCall = pkt.is_group === "1" || Boolean(targetChat && targetChat.chat_type !== "direct");
                if (isGroupCall) {
                  const answered = Boolean((window as unknown as { __hgCallAnswered?: boolean }).__hgCallAnswered);
                  if (pkt.type === "webrtc_hangup" && pkt.cancel_all && !answered && sigCallId) {
                    const cur = callStateRef.current;
                    if (cur && cur.chatId === sigChatId && cur.callId === sigCallId && cur.isIncoming && !cur.autoAnswer) {
                      markCallEnded(sigChatId, sigCallId);
                      notifyAndroidCallCleanup(sigChatId, sigCallId);
                      setCallState(null);
                      setCallSignals([]);
                    }
                  }
                  return;
                }
                const resolvedCallId = sigCallId || callStateRef.current?.callId;
                markCallEnded(sigChatId, resolvedCallId);
                notifyAndroidCallCleanup(sigChatId, resolvedCallId);
                if (callStateRef.current && callStateRef.current.chatId === sigChatId) {
                  setCallState(null);
                  setCallSignals([]);
                  if (pkt.type === "webrtc_busy") showNoticeRef.current("Người nhận đang bận");
                  else if (pkt.type === "call_declined") { forceStopAllCallAudio(); showNoticeRef.current("Người nhận đã từ chối cuộc gọi"); }
                  else showNoticeRef.current("Cuộc gọi đã kết thúc");
                }
                return;
              }
              if (pkt.type === "webrtc_offer") {
                const directOfferChat = chatsRef.current.find((c) => c.id === sigChatId);
                if (!sigCallId && !callStateRef.current && directOfferChat?.chat_type !== "direct") return;
                if (isStaleCall(sigChatId, sigCallId)) return;
                if (directOfferChat && directOfferChat.chat_type !== "direct" && !callStateRef.current) return;
                const busyCur = callStateRef.current;
                if (busyCur && busyCur.chatId !== sigChatId) {
                  try {
                    sock.send(HgOpcode.MSG_BIN, { type: "webrtc_busy", chat_id: sigChatId, call_id: sigCallId });
                  } catch {}
                  showNoticeRef.current("Có cuộc gọi đến khi bạn đang trong cuộc gọi khác");
                  return;
                }
                if (busyCur && busyCur.chatId === sigChatId && !busyCur.isIncoming && !pkt.restart) {
                  return;
                }
                if (!busyCur && pkt.restart) {
                  return;
                }
                setCallState((prev) =>
                  prev
                    ? {
                        ...prev,
                        callId: prev.callId || sigCallId,
                        initialOffer: prev.initialOffer || (pkt.sdp as RTCSessionDescriptionInit) || null,
                      }
                    : {
                        callId: sigCallId,
                        chatId: sigChatId || activeChatId,
                        chatTitle: activeChatTitleRef.current || "Cuộc gọi đến",
                        video: Boolean(pkt.video),
                        isIncoming: true,
                        autoAnswer: false,
                        initialOffer: (pkt.sdp as RTCSessionDescriptionInit) || null,
                      }
                );
              }
              const nextId = sigSeqRef.current++;
              setCallSignals((prev) => [...prev, { id: nextId, payload: pkt }]);
            }
          },
          () => {
            if (!cancelled) {
              const fastUntil = (window as unknown as { __hgFastReconnectUntil?: number }).__hgFastReconnectUntil || 0;
              retryTimer = window.setTimeout(connectRoom, Date.now() < fastUntil ? 100 : 1000);
            }
          }
        , async () => { const t = await resolveActiveAuthToken(); return t ? { type: "auth", token: t, device_id: getDeviceId() } : null; });
        chatWsRef.current = sock;
        const __hgAttachE2eeOnOpen = () => {
          window.dispatchEvent(new Event("hg-ws-open"));
          const targetChatId = activeChatIdRef?.current || activeChatId;
          if (!targetChatId) return;
          if (getRoomE2eeStatus(targetChatId) !== "verified") {
            sock.send(HgOpcode.MSG_BIN, { type: "e2ee_key_request", chat_id: targetChatId });
          }
        };
        if (sock.ws) {
          if (sock.ws.readyState === WebSocket.OPEN) {
            __hgAttachE2eeOnOpen();
          } else {
            sock.ws.addEventListener("open", __hgAttachE2eeOnOpen, { once: true });
          }
        }
      } catch {}
    };

    connectRoom();
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      chatWsRef.current?.close();
      chatWsRef.current = null;
    };
  }, [hasActiveSession, activeChatId, requires2FA, me?.id, loadChatDetail, loadChats, decryptChatMessage, isStaleCall, markCallEnded]);

  useEffect(() => {
    if (skipAutoScrollRef.current) return;
    msgEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  useEffect(() => {
    const syncPrefs = () => setGpsEnabled(localStorage.getItem("rg_gps_disabled") !== "1");
    window.addEventListener("rg_prefs_changed", syncPrefs);
    return () => window.removeEventListener("rg_prefs_changed", syncPrefs);
  }, []);

  useEffect(() => {
    if (!hasActiveSession || requires2FA) return;
    const nextPath = activeChatId ? `/c/${encodeURIComponent(activeChatId)}` : sidebarTab === "contacts" ? "/contacts" : sidebarTab === "groups" ? "/groups" : "/";
    if (window.location.pathname !== nextPath || window.location.search) {
      window.history.replaceState({}, "", nextPath);
    }
  }, [hasActiveSession, requires2FA, activeChatId, sidebarTab]);

  useEffect(() => {
    if (!hasActiveSession || requires2FA) return;
    const syncOnWake = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      flushOfflineOutbox().catch(() => {});
      loadChats().catch(() => {});
      loadContacts().catch(() => {});
      if (activeChatId) {
        loadChatDetail(activeChatId).catch(() => {});
      }
      if (inboxWsRef.current && inboxWsRef.current.ws.readyState !== WebSocket.OPEN) {
        inboxWsRef.current.close();
      }
      if (chatWsRef.current && chatWsRef.current.ws.readyState !== WebSocket.OPEN) {
        chatWsRef.current.close();
      }
    };
    const forceReconnectSockets = () => {
      (window as unknown as { __hgFastReconnectUntil?: number }).__hgFastReconnectUntil = Date.now() + 5000;
      try { inboxWsRef.current?.close(); } catch {}
      try { chatWsRef.current?.close(); } catch {}
    };
    (window as unknown as { __hgForceReconnectSockets?: () => void }).__hgForceReconnectSockets = forceReconnectSockets;
    document.addEventListener("visibilitychange", syncOnWake);
    window.addEventListener("online", forceReconnectSockets);
    return () => {
      delete (window as unknown as { __hgForceReconnectSockets?: () => void }).__hgForceReconnectSockets;
      document.removeEventListener("visibilitychange", syncOnWake);
      window.removeEventListener("online", forceReconnectSockets);
    };
  }, [hasActiveSession, requires2FA, activeChatId, loadChats, loadContacts, loadChatDetail, flushOfflineOutbox]);

  const broadcastRoom = useCallback((payload: Record<string, unknown>) => {
    const pType = String(payload.type || "");
    const isMediaSig = pType === "webrtc_offer" || pType === "webrtc_answer" || pType === "webrtc_ice" || pType === "webrtc_ready";
    if (isMediaSig && !callStateRef.current) return;
    const op = pType === "typing" ? HgOpcode.EPHEMERAL : HgOpcode.MSG_BIN;
    const trySendSignal = (attempt: number) => {
      if (isMediaSig && !callStateRef.current) return;
      const sock = chatWsRef.current;
      if (sock && sock.ws && sock.ws.readyState === WebSocket.OPEN) {
        sock.send(op, payload);
        return;
      }
      if (op === HgOpcode.MSG_BIN && attempt < 30) {
        window.setTimeout(() => trySendSignal(attempt + 1), 300);
      }
    };
    trySendSignal(0);
    if (payload.type === "webrtc_hangup" || payload.type === "call_declined") {
      const targetChatId = (payload.chat_id as string) || callStateRef.current?.chatId || activeChatId;
      const targetCallId = (payload.call_id as string) || callStateRef.current?.callId || "";
      const targetChat = chatsRef.current.find((c) => c.id === targetChatId);
      const isGroup = payload.is_group === "1" || Boolean(targetChat && targetChat.chat_type !== "direct");
      notifyAndroidCallCleanup(targetChatId, targetCallId);
      if (targetChatId && !isGroup) {
        apiFetch("/api/realtime/notify", {
          method: "POST",
          body: JSON.stringify({
            chat_id: targetChatId,
            call_id: targetCallId,
            event: payload.type === "call_declined" ? "call_declined" : "call_ended",
          }),
        }).catch(() => {});
      }
    }
  }, [activeChatId]);

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      prepareNewSession();
      if (authMode === "login") {
        await signInWithEmailAndPassword(auth, emailInput.trim(), passInput);
      } else {
        await createUserWithEmailAndPassword(auth, emailInput.trim(), passInput);
      }
      await ensureSessionClaimed();
    } catch (err) {
      clearPendingClaim();
      setAuthError(err instanceof Error ? err.message : "Đăng nhập thất bại");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleAuth = async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      prepareNewSession();
      await loginWithGoogle();
      await ensureSessionClaimed();
    } catch (err) {
      clearPendingClaim();
      setAuthError(err instanceof Error ? err.message : "Lỗi đăng nhập Google");
    } finally {
      setAuthBusy(false);
    }
  };

  useEffect(() => {
    const onKicked = () => {
      setCallState(null);
      setActiveChatId("");
      setAuthError("Tài khoản của bạn vừa đăng nhập trên thiết bị khác. Phiên hiện tại đã đăng xuất.");
      showNotice("Tài khoản đã đăng nhập trên thiết bị khác");
    };
    window.addEventListener("hg-session-kicked", onKicked);
    return () => window.removeEventListener("hg-session-kicked", onKicked);
  }, [showNotice]);

  const handleVerify2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/2fa/verify", {
        method: "POST",
        body: JSON.stringify({ code: twoFaInput }),
      });
      setTwoFaInput("");
      await loadMe();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Mã 2FA không đúng");
    }
  };

  const handleEnablePermissions = async () => {
    const res = await requestAllDevicePermissions();
    setPushReady(res.push);
    showNotice(
      res.push
        ? "Đã bật thông báo, micro & camera thành công!"
        : "Hãy cài HG CHAT ra Màn hình chính để nhận chuông thông báo."
    );
  };

  const handleSearchUsers = async (q: string) => {
    setUserQuery(q);
    if (!q.trim()) {
      setSearchResults([]);
      return;
    }
    try {
      const res = await apiFetch<{ users: UserProfile[] }>(
        `/api/users/search?q=${encodeURIComponent(q.trim())}`
      );
      setSearchResults(res.users || []);
    } catch {}
  };

  const handleSendFriendRequest = async (targetUserId: string) => {
    try {
      const res = await apiFetch<{ status?: string; chat?: ChatRoomItem }>("/api/contacts", {
        method: "POST",
        body: JSON.stringify({ contact_user_id: targetUserId }),
      });
      await loadContacts();
      if (res.status === "accepted" && res.chat) {
        await loadChats();
        setActiveChatId(res.chat.id);
        setSidebarTab("chats");
        setMobileMenuOpen(false);
        showNotice("Đã trở thành bạn bè!");
      } else {
        showNotice("Đã gửi lời mời kết bạn");
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Không gửi được lời mời");
    }
  };

  const handleAcceptFriend = async (requesterId: string) => {
    try {
      const res = await apiFetch<{ chat?: ChatRoomItem }>("/api/contacts/accept", {
        method: "POST",
        body: JSON.stringify({ requester_id: requesterId }),
      });
      await Promise.all([loadContacts(), loadChats()]);
      showNotice("Đã đồng ý kết bạn!");
      if (res.chat) {
        setActiveChatId(res.chat.id);
        setSidebarTab("chats");
        setMobileMenuOpen(false);
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Lỗi xác nhận kết bạn");
    }
  };

  const handleRemoveContact = async (targetUserId: string) => {
    try {
      await apiFetch(`/api/contacts/${encodeURIComponent(targetUserId)}`, {
        method: "DELETE",
      });
      await loadContacts();
      showNotice("Đã cập nhật danh bạ");
    } catch {}
  };

  const handleOpenDirectChat = async (targetUserId: string) => {
    try {
      const res = await apiFetch<{ chat: ChatRoomItem }>("/api/chats", {
        method: "POST",
        body: JSON.stringify({
          chat_type: "direct",
          target_user_id: targetUserId,
          retention_days: settings?.default_retention_days ?? 29,
        }),
      });
      openedDirectChatRef.current = res.chat;
      activeChatIdRef.current = res.chat.id;
      setChats((prev) => (prev.some((c) => c.id === res.chat.id) ? prev : [res.chat, ...prev]));
      setActiveChatId(res.chat.id);
      setSidebarTab("chats");
      setMobileMenuOpen(false);
      loadChats().catch(() => {});
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Không thể mở cuộc trò chuyện");
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupTitle.trim()) return;
    try {
      const res = await apiFetch<{ chat: ChatRoomItem }>("/api/chats", {
        method: "POST",
        body: JSON.stringify({
          chat_type: groupType,
          title: groupTitle.trim(),
          member_ids: selectedMemberIds,
          retention_days: settings?.default_retention_days ?? 29,
        }),
      });
      setShowNewGroup(false);
      setGroupTitle("");
      setSelectedMemberIds([]);
      await loadChats();
      setActiveChatId(res.chat.id);
      setMobileMenuOpen(false);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Lỗi tạo nhóm/kênh");
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    try {
      await apiFetch(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" });
      if (openedDirectChatRef.current?.id === chatId) {
        openedDirectChatRef.current = null;
      }
      await clearCachedChatData(chatId);
      setChats((prev) => prev.filter((x) => x.id !== chatId));
      setSwipedChatId("");
      if (activeChatId === chatId) {
        setActiveChatId("");
        setMobileMenuOpen(true);
      }
      showNotice("Đã xóa cuộc trò chuyện");
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Không thể xóa cuộc trò chuyện");
    }
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteCodeInput.trim()) return;
    try {
      const res = await apiFetch<{ chat: ChatRoomItem }>("/api/chats/join", {
        method: "POST",
        body: JSON.stringify({ invite_code: inviteCodeInput.trim() }),
      });
      setInviteCodeInput("");
      getOrCreateRoomKey(res.chat.id).catch(() => {});
      await loadChats();
      setActiveChatId(res.chat.id);
      setMobileMenuOpen(false);
      showNotice(`Đã tham gia ${res.chat.title}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Mã mời không hợp lệ");
    }
  };

  const handleSendMessage = async (
    e?: React.FormEvent,
    override?: { content: string; msgType: string; mediaKey?: string }
  ) => {
    if (e) e.preventDefault();
    if (!activeChatId) return;

    const memberIds = members.map((m) => m.user_id).filter(Boolean);

    if (editingMsg && !override) {
      const trimmed = draftText.trim();
      if (!trimmed) return;
      try {
        const guard = inspectTextForMaliciousLinks(trimmed);
        if (!guard.ok) throw new Error(guard.reason || "Liên kết nhạy cảm bị chặn");
        const enc = await encryptMessageForChat(activeChatId, trimmed, memberIds);
        setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
        const res = await apiFetch<{ message: ChatMessage }>(`/api/messages/${editingMsg.id}`, {
          method: "PUT",
          body: JSON.stringify({ content: enc.content }),
        });
        const displayMsg: ChatMessage = { ...res.message, content: trimmed };
        upsertCachedMessage(displayMsg).catch(() => {});
        setMessages((prev) => prev.map((m) => (m.id === editingMsg.id ? displayMsg : m)));
        broadcastRoom({ type: "message_edited", message: res.message });
        setEditingMsg(null);
        setDraftText("");
      } catch (err) {
        showNotice(err instanceof Error ? err.message : "Lỗi sửa tin nhắn");
      }
      return;
    }

    const plainContent = override ? override.content : draftText.trim();
    const msgType = override ? override.msgType : "text";
    const mediaKey = override?.mediaKey || "";
    if (!plainContent && !mediaKey) return;

    if (msgType === "text") {
      const guard = inspectTextForMaliciousLinks(plainContent);
      if (!guard.ok) {
        showNotice(guard.reason || "Liên kết nhạy cảm bị chặn");
        return;
      }
    }

    if (!override) setDraftText("");
    const currentReply = replyTo;
    setReplyTo(null);

    const queueOffline = async () => {
      const tempId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const { optimisticMsg } = await enqueueOfflineMessage({
        client_msg_id: tempId,
        chat_id: activeChatId,
        sender_id: me?.id || "",
        content: plainContent,
        msg_type: msgType,
        reply_to_id: currentReply?.id || "",
        media_key: mediaKey,
        created_at: Date.now(),
      });
      setMessages((prev) => [...prev, optimisticMsg]);
      showNotice("Đang ngoại tuyến — tin nhắn đã lưu và sẽ tự gửi khi có mạng");
    };

    if (typeof navigator !== "undefined" && !navigator.onLine && !mediaKey) {
      await queueOffline();
      return;
    }

    try {
      let wireContent = plainContent;
      if (msgType === "text" || msgType === "location") {
        const enc = await encryptMessageForChat(activeChatId, plainContent, memberIds);
        if (!enc.encrypted || (!enc.content.startsWith(E2EE_TEXT_PREFIX) && !(enc.content.startsWith(E2EE_TEXT_PREFIX_V3) || enc.content.startsWith(E2EE_TEXT_PREFIX_V2)))) {
          throw new Error("Chặn gửi tin nhắn chưa được mã hóa E2EE");
        }
        wireContent = enc.content;
        setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
      }

      const res = await apiFetch<{ message: ChatMessage }>(
        `/api/chats/${activeChatId}/messages`,
        {
          method: "POST",
          body: JSON.stringify({
            content: wireContent,
            msg_type: msgType,
            reply_to_id: currentReply?.id || "",
            media_key: mediaKey,
          }),
        }
      );
      const displayMsg: ChatMessage = { ...res.message, content: plainContent };
      upsertCachedMessage(displayMsg).catch(() => {});
      setMessages((prev) =>
        prev.some((m) => m.id === displayMsg.id) ? prev : [...prev, displayMsg]
      );
      apiFetch("/api/realtime/notify", {
        method: "POST",
        body: JSON.stringify({
          chat_id: activeChatId,
          event: "new_message",
          message: res.message,
        }),
      }).catch(() => {});
      loadChats().catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      const isNetworkErr =
        (typeof navigator !== "undefined" && !navigator.onLine) ||
        /failed to fetch|network|load failed|timeout/i.test(msg);
      if (isNetworkErr && !mediaKey) {
        await queueOffline();
      } else {
        showNotice(msg || "Lỗi gửi tin nhắn");
      }
    }
  };

  const uploadBlobToR2 = async (file: Blob, fileName: string, mimeType: string) => {
    if (!activeChatId) return;
    if (file.size > 500 * 1024 * 1024) {
      showNotice("Tệp vượt quá giới hạn tối đa 500MB");
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    try {
      const memberIds = members.map((m) => m.user_id).filter(Boolean);
      const uploaded = await uploadPrivateMedia(
        activeChatId,
        file,
        fileName,
        (pct) => setUploadProgress(pct),
        mimeType || "application/octet-stream",
        memberIds
      );
      setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
      await handleSendMessage(undefined, {
        content: uploaded.encryptedMeta || fileName,
        msgType: uploaded.msgType,
        mediaKey: uploaded.mediaKey,
      });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Lỗi gửi tệp");
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleToggleRecordAudio = async () => {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      audioChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        uploadBlobToR2(blob, `voice_${Date.now()}.webm`, "audio/webm");
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      showNotice("Không truy cập được Micro để ghi âm");
    }
  };

  const parseLocationPayload = (raw: string): { lat: number; lng: number; label: string; coordsText: string } | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        const lat = Number(obj.lat);
        const lng = Number(obj.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const coordsText = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
          return { lat, lng, label: String(obj.label || "").trim() || "Vị trí được chia sẻ", coordsText };
        }
      } catch {}
    }
    const parts = trimmed.split(",").map((s) => Number(s.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      return {
        lat: parts[0],
        lng: parts[1],
        label: "Vị trí được chia sẻ",
        coordsText: `${parts[0].toFixed(5)}, ${parts[1].toFixed(5)}`,
      };
    }
    return null;
  };

  const handleShareLocation = () => {
    if (!("geolocation" in navigator)) {
      showNotice("Trình duyệt không hỗ trợ định vị GPS");
      return;
    }
    showNotice("Đang xác định vị trí của bạn...");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        let label = "";
        try {
          const ctrl = new AbortController();
          const timer = window.setTimeout(() => ctrl.abort(), 2500);
          const geoRes = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=vi`,
            { signal: ctrl.signal }
          );
          window.clearTimeout(timer);
          if (geoRes.ok) {
            const g = await geoRes.json();
            label = [g.locality, g.city || g.principalSubdivision, g.countryName]
              .filter((x: unknown) => typeof x === "string" && x.trim().length > 0)
              .filter((v: string, idx: number, arr: string[]) => arr.indexOf(v) === idx)
              .join(", ");
          }
        } catch {}
        const payload = JSON.stringify({ lat, lng, label: label || "Vị trí hiện tại" });
        handleSendMessage(undefined, { content: payload, msgType: "location" });
      },
      () => showNotice("Không lấy được tọa độ GPS. Hãy cấp quyền vị trí."),
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }
    );
  };

  const handleStartCall = (video: boolean) => {
    if (!activeChat) return;
    const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const isGroup = activeChat.chat_type !== "direct";
    setCallState({
      callId,
      chatId: activeChat.id,
      chatTitle: activeChat.title,
      video,
      isIncoming: false,
      autoAnswer: false,
      initialOffer: null,
    });
    apiFetch("/api/calls/ring", {
      method: "POST",
      body: JSON.stringify({
        chat_id: activeChat.id,
        call_id: callId,
        video,
        is_group: isGroup,
        chat_title: activeChat.title,
      }),
    }).catch(() => {});
    apiFetch("/api/realtime/notify", {
      method: "POST",
      body: JSON.stringify({
        chat_id: activeChat.id,
        call_id: callId,
        event: "incoming_call",
        video,
        is_group: isGroup,
        chat_title: activeChat.title,
      }),
    }).catch(() => {});
  };

  if (!authReady) {
    return (
      <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center">
        <div className="text-sm text-indigo-400 animate-pulse font-semibold">Đang khởi động HG CHAT...</div>
      </div>
    );
  }

  if (!hasActiveSession) {
    return (
      <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl hg-modal-surface p-6 sm:p-8 space-y-6 animate-hg-modal">
          <div className="text-center space-y-2">
            <img src="/logo.png" alt="HG CHAT" className="w-14 h-14 mx-auto rounded-2xl border border-indigo-400/30 shadow-lg object-cover" />
            <h1 className="text-2xl font-black tracking-tight hg-brand-gradient">HG CHAT</h1>
            <p className="text-xs hg-text-muted">Nhắn tin riêng tư Zero-Knowledge E2EE, gọi thoại & video tốc độ cao</p>
          </div>

          {authError && (
            <div className="p-3 rounded-2xl bg-rose-500/12 border border-rose-400/30 text-xs text-rose-300">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={authBusy}
            onClick={handleGoogleAuth}
            className="w-full py-3 px-4 rounded-2xl bg-white text-zinc-900 font-semibold text-sm hover:bg-zinc-100 transition shadow-lg shadow-black/20 hg-press"
          >
            Tiếp tục nhanh với Google
          </button>

          <form onSubmit={handleEmailAuth} className="space-y-3 hg-safe-bottom">
            <input
              type="email"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="Email đăng nhập"
              className="w-full px-3.5 py-2.5 rounded-2xl hg-input text-sm"
            />
            <input
              type="password"
              required
              value={passInput}
              onChange={(e) => setPassInput(e.target.value)}
              placeholder="Mật khẩu"
              className="w-full px-3.5 py-2.5 rounded-2xl hg-input text-sm"
            />
            <button
              type="submit"
              disabled={authBusy}
              className="w-full py-3 rounded-2xl hg-btn-primary font-semibold text-sm"
            >
              {authMode === "login" ? "Đăng nhập bằng Email" : "Đăng ký tài khoản mới"}
            </button>
          </form>

          <div className="text-center">
            <button
              type="button"
              onClick={() => setAuthMode(authMode === "login" ? "register" : "login")}
              className="text-xs text-indigo-400 hover:underline font-medium"
            >
              {authMode === "login" ? "Chưa có tài khoản? Đăng ký ngay" : "Đã có tài khoản? Đăng nhập"}
            </button>
          </div>

          <div className="pt-3 border-t border-white/[0.08] text-center space-y-1.5 text-[11px] hg-text-muted">
            <p>Bằng việc tiếp tục, bạn đồng ý với quy định của HG CHAT:</p>
            <div className="flex items-center justify-center gap-3 text-indigo-400 font-medium">
              <button type="button" onClick={() => setLegalTab("terms")} className="hover:underline">
                Điều khoản sử dụng
              </button>
              <span className="opacity-40">•</span>
              <button type="button" onClick={() => setLegalTab("privacy")} className="hover:underline">
                Chính sách bảo mật
              </button>
              <span className="opacity-40">•</span>
              <button type="button" onClick={() => setLegalTab("tech")} className="hover:underline">
                Công nghệ
              </button>
            </div>
          </div>
        </div>
        {legalTab && <LegalModal initialTab={legalTab} onClose={() => setLegalTab(null)} />}
      </div>
    );
  }

  if (pinLocked) {
    const savedPin = localStorage.getItem("rg_lock_pin") || "";
    let pendingCall: { chatId: string; callId?: string; video?: boolean; autoAnswer?: boolean; ts?: number } | null = null;
    if (callState && callState.isIncoming && !isStaleCall(callState.chatId, callState.callId)) {
      pendingCall = { chatId: callState.chatId, callId: callState.callId, video: callState.video, autoAnswer: true };
    } else {
      try {
        const raw = sessionStorage.getItem("hg_pending_call");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.chatId && Date.now() - Number(parsed.ts || 0) < 60_000 && !isStaleCall(parsed.chatId, parsed.callId)) {
            pendingCall = parsed;
          }
        }
      } catch {}
    }
    return (
      <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
        <div className="w-full max-w-xs rounded-3xl hg-modal-surface p-6 text-center space-y-4 animate-hg-modal">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center mx-auto text-indigo-400">
            <Lock className="w-6 h-6" />
          </div>
          {pendingCall && (
            <div className="px-3 py-2 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-xs font-semibold animate-pulse">
              Cuộc gọi đến — Nhập mã PIN để vào cuộc gọi ngay
            </div>
          )}
          <h2 className="font-bold text-base">Nhập mã PIN mở khóa HG CHAT</h2>
          <input
            type="password"
            inputMode="numeric"
            autoFocus
            maxLength={6}
            value={pinAttempt}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "");
              setPinAttempt(v);
              if (v === savedPin) {
                if (pendingCall) {
                  try { sessionStorage.removeItem("hg_pending_call"); } catch {}
                  const found = chats.find((c) => c.id === pendingCall!.chatId);
                  setSidebarTab("chats");
                  setMobileMenuOpen(false);
                  setActiveChatId(pendingCall.chatId);
                  setCallState((prev) => ({
                    callId: pendingCall!.callId || prev?.callId || "",
                    chatId: pendingCall!.chatId,
                    chatTitle: found?.title || prev?.chatTitle || "Cuộc gọi đến",
                    video: Boolean(pendingCall!.video),
                    isIncoming: true,
                    autoAnswer: true,
                    initialOffer: prev && prev.chatId === pendingCall!.chatId ? prev.initialOffer : null,
                  }));
                }
                setPinLocked(false);
                setPinAttempt("");
              }
            }}
            placeholder="••••••"
            className="w-full text-center tracking-[0.5em] font-mono text-lg py-2.5 rounded-2xl hg-input"
          />
        </div>
      </div>
    );
  }

  if (requires2FA) {
    return (
      <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
        <form onSubmit={handleVerify2FA} className="w-full max-w-sm rounded-3xl hg-modal-surface p-6 space-y-4 text-center hg-safe-bottom animate-hg-modal">
          <h2 className="font-bold text-base">Xác thực bảo mật 2 lớp (2FA)</h2>
          <p className="text-xs hg-text-muted">Nhập mã 6 số từ ứng dụng Authenticator của bạn</p>
          <input
            maxLength={6}
            value={twoFaInput}
            onChange={(e) => setTwoFaInput(e.target.value.replace(/\D/g, ""))}
            placeholder="000000"
            className="w-full text-center font-mono text-xl tracking-widest py-3 rounded-2xl hg-input"
          />
          <button
            type="submit"
            className="w-full py-3 rounded-2xl hg-btn-primary font-semibold text-sm"
          >
            Xác nhận
          </button>
        </form>
      </div>
    );
  }

  const memberNameMap = new Map(members.map((m) => [m.user_id, m.display_name]));
  const msgIndexMap = new Map(messages.map((item, idx) => [item.id, idx]));
  const readersByMsgId = new Map<string, string[]>();
  members.forEach((mem) => {
    const readId = (mem as unknown as { last_read_msg_id?: string }).last_read_msg_id;
    if (!mem.user_id || mem.user_id === me?.id || !readId || !msgIndexMap.has(readId)) return;
    const arr = readersByMsgId.get(readId) || [];
    arr.push(mem.display_name || "Thành viên");
    readersByMsgId.set(readId, arr);
  });
  const directChats = chats.filter((c) => c.chat_type === "direct");
  const groupChats = chats.filter((c) => c.chat_type !== "direct");
  const unreadDirectCount = directChats.reduce((sum, c) => sum + (c.unread_count || 0), 0);
  const unreadGroupCount = groupChats.reduce((sum, c) => sum + (c.unread_count || 0), 0);
  const visibleChats = sidebarTab === "groups" ? groupChats : directChats;
  const filteredChats = visibleChats.filter((c) =>
    c.title.toLowerCase().includes(chatFilter.toLowerCase())
  );
  const pinnedMsg = [...messages].reverse().find((m) => m.is_pinned === 1);
  const friendIds = new Set(contacts.map((c) => c.user_id));
  const incomingIds = new Set(incomingReqs.map((c) => c.user_id));
  const outgoingIds = new Set(outgoingReqs.map((c) => c.user_id));

  return (
    <>
      {showSafetyModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-hg-fade"
          onClick={() => setShowSafetyModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl hg-modal-surface p-6 space-y-4 animate-hg-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-emerald-300 font-bold text-sm">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <span>Mã xác minh an toàn E2EE</span>
              </div>
              <button
                type="button"
                onClick={() => setShowSafetyModal(false)}
                className="w-7 h-7 rounded-full hg-btn-secondary flex items-center justify-center"
                aria-label="Đóng"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-xs hg-text-muted leading-relaxed">
              So sánh 60 chữ số này với thiết bị của đối phương (trong mục Thông tin phòng chat trên Android hoặc Web). Nếu trùng khớp hoàn toàn, cuộc trò chuyện được bảo vệ Zero-Knowledge E2EE.
            </p>
            <pre className="p-4 rounded-2xl hg-input text-center font-mono text-sm tracking-wider text-emerald-300 leading-7 select-all whitespace-pre-wrap">
              {safetyCode}
            </pre>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(safetyCode.replace(/\s+/g, " ").trim());
                showNotice("Đã sao chép mã xác minh an toàn");
              }}
              className="w-full py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 font-semibold text-xs hover:bg-emerald-500/25 transition hg-press"
            >
              Sao chép mã xác minh
            </button>
          </div>
        </div>
      )}

      <div className="h-dvh hg-app-shell flex overflow-hidden relative">
        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full hg-glass-bar border text-xs text-indigo-300 font-medium shadow-2xl animate-hg-modal">
            {toast}
          </div>
        )}

        {inAppBanner && (
          <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-md rounded-2xl hg-modal-surface p-3 flex items-center justify-between gap-3 hg-safe-top animate-hg-modal">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-indigo-400 truncate">{inAppBanner.title}</div>
              <div className="text-xs hg-text-sub truncate mt-0.5">{inAppBanner.body}</div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (inAppBanner.chatId) {
                    setActiveChatId(inAppBanner.chatId);
                    setSidebarTab("chats");
                    setMobileMenuOpen(false);
                  } else if (inAppBanner.tab === "contacts") {
                    setSidebarTab("contacts");
                    setMobileMenuOpen(true);
                  }
                  setInAppBanner(null);
                }}
                className="px-3 py-1.5 rounded-xl hg-btn-primary text-xs font-semibold"
              >
                Xem ngay
              </button>
              <button
                type="button"
                onClick={() => setInAppBanner(null)}
                className="p-1.5 rounded-lg hg-text-muted hover:hg-text-main"
                aria-label="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* SIDEBAR */}
        <aside
          className={`${
            mobileMenuOpen ? "flex" : "hidden"
          } md:flex flex-col w-full md:w-80 lg:w-[340px] border-r hg-sidebar shrink-0`}
        >
          {/* Sidebar Header */}
          <div className="px-4 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-2 hg-safe-top">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative shrink-0">
                <img
                  src="/logo.png"
                  alt="HG CHAT"
                  className="w-9 h-9 rounded-xl border border-indigo-400/30 object-cover shadow-sm"
                />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#0D0F16] absolute -bottom-0.5 -right-0.5" />
              </div>
              <div className="min-w-0">
                <div className="font-extrabold text-[15px] tracking-tight hg-brand-gradient">HG CHAT</div>
                <div className="text-[11px] hg-text-muted truncate">
                  {me?.display_name} <span className="opacity-70">({me?.username})</span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setShowSettings(true)}
                title="Cài đặt"
                className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center"
              >
                <Settings className="w-4 h-4" />
              </button>
              <button
                onClick={() => logoutSession()}
                title="Đăng xuất"
                className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-rose-400 hover:border-rose-500/40"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>

          {!pushReady && (
            <div className="mx-3 mt-3 p-3 rounded-2xl bg-indigo-500/10 border border-indigo-400/25 text-xs space-y-2">
              <div className="flex items-center gap-2 font-semibold text-indigo-300">
                <Bell className="w-4 h-4 shrink-0" /> Bật chuông thông báo cuộc gọi & tin nhắn
              </div>
              {isIosSafari() && !isAppInstalledStandalone() ? (
                <p className="text-[11px] hg-text-sub leading-relaxed">
                  Trên iPhone: bấm <strong>Chia sẻ</strong> → <strong>Thêm vào Màn hình chính</strong> rồi mở lại ứng dụng để bật thông báo.
                </p>
              ) : (
                <button
                  onClick={handleEnablePermissions}
                  className="w-full py-1.5 rounded-xl hg-btn-primary text-xs font-semibold"
                >
                  Cấp quyền Thông báo & Micro
                </button>
              )}
            </div>
          )}

          {/* Segmented Navigation Tabs */}
          <div className="px-3 pt-3">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl hg-segmented text-xs font-semibold">
              <button
                onClick={() => setSidebarTab("chats")}
                className={`py-2 px-1.5 rounded-xl flex items-center justify-center gap-1.5 transition-all hg-press ${
                  sidebarTab === "chats" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                <span>Tin nhắn</span>
                {unreadDirectCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-indigo-500 text-white text-[10px] font-bold">
                    {unreadDirectCount > 99 ? "99+" : unreadDirectCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setSidebarTab("groups")}
                className={`py-2 px-1.5 rounded-xl flex items-center justify-center gap-1.5 transition-all hg-press ${
                  sidebarTab === "groups" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" />
                <span>Nhóm</span>
                {unreadGroupCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-indigo-500 text-white text-[10px] font-bold">
                    {unreadGroupCount > 99 ? "99+" : unreadGroupCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setSidebarTab("contacts")}
                className={`py-2 px-1.5 rounded-xl flex items-center justify-center gap-1.5 transition-all hg-press ${
                  sidebarTab === "contacts" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
                }`}
              >
                <span>Danh bạ</span>
                {incomingReqs.length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                    {incomingReqs.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          <>
            <KeepAlivePane active={sidebarTab === "chats" || sidebarTab === "groups"}>
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="p-3 space-y-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 hg-text-muted absolute left-3.5 top-2.5" />
                    <input
                      value={chatFilter}
                      onChange={(e) => setChatFilter(e.target.value)}
                      placeholder={sidebarTab === "groups" ? "Tìm nhóm hoặc kênh..." : "Tìm tin nhắn 1-1..."}
                      className="w-full pl-9 pr-3 py-2 rounded-xl hg-input text-xs"
                    />
                  </div>
                  {sidebarTab === "groups" && (
                    <div className="flex gap-2 pt-0.5">
                      <button
                        onClick={() => setShowNewGroup(true)}
                        className="flex-1 py-1.5 px-2.5 rounded-xl hg-btn-secondary text-[11px] font-semibold text-indigo-300 flex items-center justify-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Tạo Nhóm
                      </button>
                      <form onSubmit={handleJoinByCode} className="flex gap-1 flex-1 hg-safe-bottom">
                        <input
                          value={inviteCodeInput}
                          onChange={(e) => setInviteCodeInput(e.target.value)}
                          placeholder="Mã mời..."
                          className="w-full px-2.5 py-1.5 rounded-xl hg-input text-[11px]"
                        />
                        <button
                          type="submit"
                          className="px-2.5 py-1.5 rounded-xl hg-btn-primary text-[11px] font-semibold"
                        >
                          Vào
                        </button>
                      </form>
                    </div>
                  )}
                </div>

                {/* Chat List — Floating Rounded Cards */}
                <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
                  {filteredChats.map((c) => {
                    const isSwiped = swipedChatId === c.id;
                    const isActive = c.id === activeChatId;
                    const initial = (c.title || "H").trim().charAt(0).toUpperCase();
                    return (
                      <div
                        key={c.id}
                        onTouchStart={(e) => {
                          touchStartXRef.current = e.touches[0].clientX;
                          if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
                          longPressTimerRef.current = window.setTimeout(() => setSwipedChatId(c.id), 550);
                        }}
                        onTouchMove={(e) => {
                          const dx = e.touches[0].clientX - touchStartXRef.current;
                          if (Math.abs(dx) > 12 && longPressTimerRef.current) {
                            window.clearTimeout(longPressTimerRef.current);
                          }
                          if (dx < -45) setSwipedChatId(c.id);
                          if (dx > 35 && isSwiped) setSwipedChatId("");
                        }}
                        onTouchEnd={() => {
                          if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
                        }}
                        className={`relative flex items-center rounded-2xl border border-transparent group transition-all duration-150 overflow-hidden ${
                          isActive ? "hg-chat-item-active" : "hg-chat-item"
                        }`}
                      >
                        <button
                          onClick={() => {
                            if (isSwiped) {
                              setSwipedChatId("");
                              return;
                            }
                            setActiveChatId(c.id);
                            setMobileMenuOpen(false);
                          }}
                          className="flex-1 min-w-0 px-3 py-2.5 text-left flex items-center gap-3"
                        >
                          <div className="relative w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500/25 via-blue-500/20 to-purple-500/25 border border-white/[0.1] flex items-center justify-center font-bold text-sm text-indigo-200 shrink-0">
                            {initial}
                            {c.peer_online && (
                              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#0D0F16] shadow-[0_0_8px_rgba(52,211,153,0.7)] absolute bottom-0 right-0" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-sm hg-text-main truncate">{c.title}</span>
                            </div>
                            <div className="text-[11px] hg-text-muted mt-0.5 flex items-center gap-1.5">
                              <span>
                                {c.chat_type === "direct"
                                  ? "Riêng tư"
                                  : c.chat_type === "channel"
                                  ? "Kênh"
                                  : "Nhóm"}
                              </span>
                              <span className="opacity-50">•</span>
                              <span>Tự hủy {c.retention_days} ngày</span>
                            </div>
                          </div>
                          {(c.unread_count || 0) > 0 && !isSwiped && (
                            <span className="px-2 py-0.5 rounded-full hg-btn-primary font-bold text-[11px]">
                              {c.unread_count}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteChat(c.id)}
                          title="Xóa cuộc trò chuyện"
                          className={`${
                            isSwiped
                              ? "flex px-4 self-stretch items-center bg-rose-600 text-white"
                              : "hidden group-hover:flex p-2 mr-2 rounded-xl hg-text-muted hover:text-rose-400 hover:bg-rose-500/10"
                          } text-xs font-semibold gap-1 shrink-0 transition`}
                        >
                          <Trash2 className="w-4 h-4" />
                          {isSwiped && <span>Xóa</span>}
                        </button>
                      </div>
                    );
                  })}
                  {filteredChats.length === 0 && (
                    <div className="p-8 text-center text-xs hg-text-muted leading-relaxed">
                      {sidebarTab === "groups"
                        ? "Chưa có nhóm nào. Bấm Tạo Nhóm ở trên hoặc nhập mã mời để tham gia."
                        : "Chưa có tin nhắn riêng nào. Chuyển sang tab Danh bạ để nhắn tin với bạn bè."}
                    </div>
                  )}
                </div>
              </div>
            </KeepAlivePane>

            <KeepAlivePane active={sidebarTab === "contacts"}>
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 hg-text-muted absolute left-3.5 top-2.5" />
                  <input
                    value={userQuery}
                    onChange={(e) => handleSearchUsers(e.target.value)}
                    placeholder="Tìm @username hoặc tên để kết bạn..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl hg-input text-xs"
                  />
                </div>

                {searchResults.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1">
                      Kết quả tìm kiếm
                    </div>
                    {searchResults.map((u) => (
                      <div key={u.id} className="p-2.5 rounded-2xl hg-group-card flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold hg-text-main truncate">{u.display_name}</div>
                          <div className="text-[11px] text-indigo-400 font-mono truncate">{u.username}</div>
                        </div>
                        {friendIds.has(u.id) ? (
                          <button
                            onClick={() => handleOpenDirectChat(u.id)}
                            className="px-3 py-1.5 rounded-xl hg-btn-primary text-[11px] font-semibold"
                          >
                            Nhắn tin
                          </button>
                        ) : incomingIds.has(u.id) ? (
                          <button
                            onClick={() => handleAcceptFriend(u.id)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-semibold"
                          >
                            Chấp nhận
                          </button>
                        ) : outgoingIds.has(u.id) ? (
                          <span className="text-[11px] text-amber-400 font-medium">Đã gửi lời mời</span>
                        ) : (
                          <button
                            onClick={() => handleSendFriendRequest(u.id)}
                            className="px-3 py-1.5 rounded-xl hg-btn-secondary text-[11px] font-semibold flex items-center gap-1"
                          >
                            <UserPlus className="w-3.5 h-3.5" /> Kết bạn
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {incomingReqs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 px-1">
                      Lời mời kết bạn đến ({incomingReqs.length})
                    </div>
                    {incomingReqs.map((r) => (
                      <div
                        key={r.user_id}
                        className="p-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-400/25 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold hg-text-main truncate">{r.display_name}</div>
                          <div className="text-[11px] hg-text-muted font-mono truncate">{r.username}</div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            onClick={() => handleAcceptFriend(r.user_id)}
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1"
                          >
                            <UserCheck className="w-3.5 h-3.5" /> Đồng ý
                          </button>
                          <button
                            onClick={() => handleRemoveContact(r.user_id)}
                            className="p-1.5 rounded-xl hg-btn-secondary text-rose-400"
                            title="Từ chối"
                          >
                            <UserX className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1">
                    Bạn bè ({contacts.length})
                  </div>
                  {contacts.map((c) => (
                    <div key={c.user_id} className="p-2.5 rounded-2xl hg-group-card flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold hg-text-main flex items-center gap-1.5 truncate">
                          <span>{c.nickname || c.display_name}</span>
                          {c.online && <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />}
                        </div>
                        <div className="text-[11px] hg-text-muted font-mono truncate">{c.username}</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleOpenDirectChat(c.user_id)}
                          className="px-3 py-1.5 rounded-xl hg-btn-primary text-[11px] font-semibold"
                        >
                          Nhắn tin
                        </button>
                        <button
                          onClick={() => handleRemoveContact(c.user_id)}
                          title="Xóa bạn"
                          className="p-1.5 rounded-xl hg-btn-secondary text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {contacts.length === 0 && (
                    <div className="text-xs hg-text-muted py-4 text-center">
                      Danh bạ trống. Tìm @username ở ô trên để gửi lời mời kết bạn!
                    </div>
                  )}
                </div>

                {outgoingReqs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-400 px-1">
                      Đã gửi lời mời ({outgoingReqs.length})
                    </div>
                    {outgoingReqs.map((o) => (
                      <div key={o.user_id} className="p-2.5 rounded-2xl hg-group-card flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium hg-text-sub truncate">{o.display_name}</div>
                          <div className="text-[11px] hg-text-muted font-mono truncate">{o.username}</div>
                        </div>
                        <button
                          onClick={() => handleRemoveContact(o.user_id)}
                          className="text-[11px] text-rose-400 hover:underline"
                        >
                          Hủy lời mời
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </KeepAlivePane>
          </>
        </aside>

        {/* MAIN CHAT AREA */}
        <main
          onClickCapture={(e) => {
            const target = e.target as HTMLElement | null;
            if (!target) return;
            const anchor = target.closest("a") as HTMLAnchorElement | null;
            const imgEl = target.closest("img") as HTMLImageElement | null;
            const vidEl = target.closest("video") as HTMLVideoElement | null;
            if (anchor?.hasAttribute("download")) return;
            const rawHref = anchor?.getAttribute("href") || "";
            const isMediaLink =
              !anchor?.hasAttribute("download") &&
              (/\.(png|jpe?g|gif|webp|mp4|webm|mov)(\?|$)/i.test(rawHref) ||
                (rawHref.startsWith("blob:") && Boolean(anchor?.querySelector("img, video"))));
            const isMsgImg = imgEl && !imgEl.closest("header") && !imgEl.className.includes("rounded-full");
            if (!isMediaLink && !isMsgImg && !vidEl) return;

            const clickedUrl = isMediaLink ? anchor!.href : (vidEl?.currentSrc || vidEl?.src || imgEl?.src || "");
            if (!clickedUrl) return;
            e.preventDefault();
            e.stopPropagation();

            const mainEl = e.currentTarget;
            const collected: MediaItem[] = [];
            const seen = new Set<string>();
            mainEl.querySelectorAll("a[href], img, video").forEach((el) => {
              if (el.closest("header")) return;
              if (el.tagName === "A" && el.hasAttribute("download")) return;
              if (el.tagName === "IMG" && (el as HTMLElement).className.includes("rounded-full")) return;
              const u =
                el.tagName === "A"
                  ? (el as HTMLAnchorElement).href
                  : ((el as HTMLVideoElement).currentSrc || (el as HTMLImageElement).src || "");
              if (!u || seen.has(u)) return;
              const ok =
                /\.(png|jpe?g|gif|webp|mp4|webm|mov)(\?|$)/i.test(u) ||
                (u.startsWith("blob:") && Boolean(el.querySelector?.("img, video"))) ||
                el.tagName === "IMG" ||
                el.tagName === "VIDEO";
              if (!ok) return;
              seen.add(u);
              const isVid = el.tagName === "VIDEO" || /\.(mp4|webm|mov)(\?|$)/i.test(u);
              collected.push({ url: u, kind: isVid ? "video" : "image" });
            });
            const fallbackItem: MediaItem = { url: clickedUrl, kind: vidEl ? "video" : "image" };
            const items: MediaItem[] = collected.length > 0 ? collected : [fallbackItem];
            const idx = Math.max(0, items.findIndex((it) => it.url === clickedUrl));
            setLightboxState({ items, index: idx });
          }}
          className={`${mobileMenuOpen ? "hidden" : "flex"} md:flex flex-1 flex-col hg-chat-canvas min-w-0 relative`}
        >
          {!activeChat ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-3.5">
              <div className="w-16 h-16 rounded-3xl hg-group-card flex items-center justify-center shadow-2xl">
                <img
                  src="/logo.png"
                  alt="HG CHAT"
                  className="w-12 h-12 rounded-2xl object-cover"
                />
              </div>
              <h2 className="text-lg font-extrabold hg-brand-gradient">Chào mừng đến với HG CHAT</h2>
              <p className="text-xs hg-text-muted max-w-sm leading-relaxed">
                Chọn một cuộc trò chuyện bên trái hoặc vào mục <strong>Danh bạ</strong> để tìm kiếm & kết bạn.
              </p>
            </div>
          ) : (
            <>
              {/* FROSTED GLASS CHAT HEADER */}
              <header className="px-3.5 sm:px-5 py-3 border-b hg-glass-bar flex items-center justify-between gap-2 hg-safe-top z-10">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    onClick={() => {
                      setActiveChatId("");
                      setMobileMenuOpen(true);
                    }}
                    className="md:hidden w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center shrink-0"
                  >
                    <Menu className="w-4 h-4" />
                  </button>

                  <div className="relative w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500/25 to-blue-500/25 border border-white/[0.1] flex items-center justify-center font-bold text-sm text-indigo-200 shrink-0">
                    {(activeChat.title || "H").trim().charAt(0).toUpperCase()}
                    {activeChat.peer_online && (
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#0D0F16] absolute bottom-0 right-0" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="font-bold text-sm sm:text-[15px] hg-text-main truncate flex items-center gap-2">
                      <span className="truncate">{activeChat.title}</span>
                      {roomE2eeStatus === "verified" && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowSafetyModal(true);
                            setSafetyCode("Đang tính mã xác minh khóa...");
                            computeChatSafetyFingerprint(activeChatId, me?.id || "")
                              .then((code) => setSafetyCode(code))
                              .catch((err) =>
                                setSafetyCode(err?.message || "Lỗi đồng bộ khóa — không thể tính mã xác minh")
                              );
                          }}
                          title="Bấm để đối chiếu Mã xác minh an toàn E2EE"
                          className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-400/25 text-emerald-300 hover:bg-emerald-500/20 transition shrink-0 cursor-pointer hg-press"
                        >
                          <ShieldCheck className="w-3 h-3" /> E2EE
                        </button>
                      )}
                      {roomE2eeStatus === "key_changed" && (
                        <button
                          type="button"
                          onClick={() => {
                            trustChangedKeysForChat(activeChatId)
                              .then(() => {
                                setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
                                showNotice("Đã xác minh và cập nhật khóa thiết bị mới");
                              })
                              .catch(() => {});
                          }}
                          title="Cảnh báo: Khóa thiết bị trong phòng vừa thay đổi! Bấm để xác nhận khóa mới."
                          className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-400/40 text-rose-300 hover:bg-rose-500/25 transition shrink-0 cursor-pointer hg-press"
                        >
                          ⚠️ Đổi khóa
                        </button>
                      )}
                      {roomE2eeStatus === "pending" && (
                        <span
                          title="Đang chờ thành viên đồng bộ khóa công khai E2EE"
                          className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-500/12 border border-amber-400/25 text-amber-300 shrink-0"
                        >
                          <Lock className="w-3 h-3" /> E2EE
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] hg-text-muted flex items-center gap-2">
                      {peerTypingName ? (
                        <span className="text-indigo-400 font-medium">{peerTypingName} đang nhập...</span>
                      ) : (
                        <span>
                          {activeChat.peer_online ? (
                            <span className="text-emerald-400 font-medium">Đang hoạt động</span>
                          ) : (
                            `${members.length} thành viên`
                          )}
                        </span>
                      )}
                      {activeChat.chat_type !== "direct" && (
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(activeChat.invite_code);
                            showNotice(`Đã sao chép mã mời: ${activeChat.invite_code}`);
                          }}
                          className="hidden sm:flex text-indigo-400 hover:underline items-center gap-1"
                        >
                          <Copy className="w-3 h-3" /> {activeChat.invite_code}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Action Pills */}
                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                  <select
                    title="Tự hủy tin nhắn"
                    value={activeChat.retention_days}
                    onChange={async (e) => {
                      const days = Number(e.target.value);
                      await apiFetch(`/api/chats/${activeChat.id}/retention`, {
                        method: "PUT",
                        body: JSON.stringify({ retention_days: days }),
                      });
                      loadChats().catch(() => {});
                    }}
                    className="hidden sm:block h-8 px-2.5 rounded-xl hg-btn-secondary text-[11px] font-medium cursor-pointer"
                  >
                    <option value={1}>Tự hủy 24h</option>
                    <option value={7}>Tự hủy 7 ngày</option>
                    <option value={29}>Tự hủy 29 ngày</option>
                  </select>

                  <button
                    onClick={() => handleStartCall(false)}
                    title="Gọi thoại"
                    className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-emerald-400 hover:bg-emerald-500/15 hover:border-emerald-400/30"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleStartCall(true)}
                    title="Gọi Video"
                    className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-sky-400 hover:bg-sky-500/15 hover:border-sky-400/30"
                  >
                    <Video className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRoomDrawerTab("search");
                      setShowRoomDrawer(true);
                    }}
                    title="Tìm tin nhắn trong phòng"
                    className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center hg-text-sub hover:text-indigo-400"
                  >
                    <Search className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (showRoomDrawer) {
                        setShowRoomDrawer(false);
                      } else {
                        setRoomDrawerTab("media");
                        setShowRoomDrawer(true);
                      }
                    }}
                    title="Kho Ảnh, File & Thông tin phòng"
                    className={`w-8 h-8 rounded-xl flex items-center justify-center transition hg-press ${
                      showRoomDrawer
                        ? "hg-btn-primary"
                        : "hg-btn-secondary hg-text-sub hover:text-indigo-400"
                    }`}
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>

                  {activeChat.chat_type === "direct" && activeChat.peer_user_id ? (
                    <button
                      onClick={async () => {
                        await apiFetch("/api/safety/block", {
                          method: "POST",
                          body: JSON.stringify({
                            target_user_id: activeChat.peer_user_id,
                            kind: "block",
                          }),
                        });
                        showNotice("Đã chặn người dùng này");
                        loadContacts().catch(() => {});
                      }}
                      title="Chặn liên hệ"
                      className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-rose-400 hover:bg-rose-500/15 hover:border-rose-400/30"
                    >
                      <ShieldAlert className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      onClick={async () => {
                        await apiFetch(`/api/chats/${activeChat.id}/leave`, { method: "POST" });
                        await evictRoomKey(activeChat.id);
                        setActiveChatId("");
                        setMobileMenuOpen(true);
                        loadChats().catch(() => {});
                      }}
                      title="Rời nhóm"
                      className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-rose-400 hover:bg-rose-500/15 hover:border-rose-400/30"
                    >
                      <LogOut className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </header>

              {pinnedMsg && (
                <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-400/20 backdrop-blur-md flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 text-amber-300 truncate">
                    <Pin className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Ghim: {formatMessagePreview(pinnedMsg)}</span>
                  </div>
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/messages/${pinnedMsg.id}/pin`, { method: "POST" });
                      setMessages((prev) =>
                        prev.map((m) => (m.id === pinnedMsg.id ? { ...m, is_pinned: 0 } : m))
                      );
                    }}
                    className="text-[11px] hg-text-muted hover:hg-text-main ml-2 shrink-0"
                  >
                    Bỏ ghim
                  </button>
                </div>
              )}

              {/* MESSAGE LIST */}
              <div
                ref={msgListRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (el.scrollTop < 60 && hasMoreMsgs && !loadingMoreMsgs) {
                    loadOlderMessages();
                  }
                  const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                  setShowScrollDown(distFromBottom > 260);
                }}
                className="flex-1 overflow-y-auto px-3 sm:px-6 pt-4 pb-2 space-y-2.5"
              >
                {loadingMoreMsgs && (
                  <div className="text-center text-[11px] text-indigo-400 py-1 animate-pulse">
                    Đang tải thêm tin nhắn cũ...
                  </div>
                )}

                {messages.map((m) => {
                  const isMine = m.sender_id === me?.id;
                  const replied = m.reply_to_id
                    ? messages.find((x) => x.id === m.reply_to_id)
                    : null;
                  const isDecryptError =
                    m.msg_type === "text" && m.content.startsWith("[Không giải mã được");
                  let reactions: Record<string, number> = {};
                  try {
                    reactions = JSON.parse(m.reactions_json || "{}");
                  } catch {}

                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isMine ? "items-end" : "items-start"} group animate-hg-msg`}
                    >
                      {!isMine && activeChat.chat_type !== "direct" && (
                        <span className="text-[11px] text-indigo-400 font-semibold mb-1 px-1.5">
                          {memberNameMap.get(m.sender_id) || "Thành viên"}
                        </span>
                      )}

                      {isDecryptError ? (
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/[0.03] border border-dashed border-white/[0.12] text-[11px] hg-text-muted">
                          <Lock className="w-3 h-3 opacity-75 shrink-0" />
                          <span>{m.content.replace(/^\[|\]$/g, "")}</span>
                          <span className="opacity-60">• {formatTime(m.created_at)}</span>
                        </div>
                      ) : (
                        <div
                          onClick={() => setSelectedMsgId((prev) => (prev === m.id ? "" : m.id))}
                          className={`cursor-pointer max-w-[85%] sm:max-w-[68%] rounded-2xl px-3.5 py-2.5 text-sm transition-transform duration-150 ${
                            isMine
                              ? "hg-msg-mine rounded-br-md"
                              : "hg-msg-peer rounded-bl-md"
                          }`}
                        >
                          {replied && (
                            <div className="mb-1.5 pl-2.5 border-l-2 border-white/50 text-[11px] opacity-85 truncate">
                              Trả lời: {formatMessagePreview(replied)}
                            </div>
                          )}

                          {m.msg_type === "call" ? (
                            (() => {
                              const info = parseCallRecord(m.content, isMine);
                              return (
                                <div className="flex items-center gap-3 min-w-[215px]">
                                  <div
                                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                                      info.isMissedStyle
                                        ? "bg-rose-500/20 text-rose-300"
                                        : isMine
                                        ? "bg-white/20 text-white"
                                        : "bg-emerald-500/15 text-emerald-300"
                                    }`}
                                  >
                                    {info.isMissedStyle ? (
                                      <PhoneMissed className="w-4 h-4" />
                                    ) : info.video ? (
                                      <Video className="w-4 h-4" />
                                    ) : (
                                      <PhoneCall className="w-4 h-4" />
                                    )}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className="font-semibold text-xs leading-snug">{info.title}</div>
                                    <div className="text-[11px] opacity-75">
                                      {info.sub} • {formatTime(m.created_at)}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleStartCall(info.video);
                                    }}
                                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 transition hg-press ${
                                      isMine
                                        ? "bg-white/20 hover:bg-white/30 text-white"
                                        : "hg-btn-secondary text-indigo-300"
                                    }`}
                                  >
                                    Gọi lại
                                  </button>
                                </div>
                              );
                            })()
                          ) : m.msg_type === "revoked" ? (
                            <div className="italic opacity-70 text-xs">Tin nhắn đã được thu hồi</div>
                          ) : m.msg_type === "location" ? (
                            (() => {
                              const loc = parseLocationPayload(m.content);
                              const mapUrl = loc
                                ? `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`
                                : `https://maps.google.com/?q=${encodeURIComponent(m.content)}`;
                              return (
                                <a
                                  href={mapUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={`block w-[264px] max-w-full rounded-xl overflow-hidden border transition hover:opacity-95 ${
                                    isMine
                                      ? "bg-black/25 border-white/20 text-white"
                                      : "hg-group-card hg-text-main"
                                  }`}
                                >
                                  <div className="relative h-24 w-full bg-[#0B1222] overflow-hidden flex items-center justify-center">
                                    <div
                                      className="absolute inset-0 opacity-35"
                                      style={{
                                        backgroundImage:
                                          "linear-gradient(to right, rgba(99,102,241,0.24) 1px, transparent 1px), linear-gradient(to bottom, rgba(99,102,241,0.24) 1px, transparent 1px)",
                                        backgroundSize: "20px 20px",
                                      }}
                                    />
                                    <div className="absolute w-20 h-20 rounded-full border border-indigo-400/25 bg-indigo-400/10" />
                                    <div className="relative z-10 flex flex-col items-center">
                                      <div className="w-8 h-8 rounded-full bg-rose-500 shadow-lg border-2 border-white flex items-center justify-center">
                                        <MapPin className="w-4 h-4 text-white" />
                                      </div>
                                      <div className="w-2 h-1 rounded-full bg-black/50 mt-0.5" />
                                    </div>
                                    {loc && (
                                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-black/75 border border-white/15 text-[10px] font-mono text-indigo-300">
                                        {loc.coordsText}
                                      </span>
                                    )}
                                  </div>
                                  <div className="p-2.5 space-y-1">
                                    <div className="text-xs font-semibold leading-snug line-clamp-2">
                                      {loc ? loc.label : `Vị trí GPS: ${m.content}`}
                                    </div>
                                    <div className="flex items-center justify-between text-[11px] text-indigo-300 font-medium pt-0.5">
                                      <span>Mở Google Maps & Chỉ đường</span>
                                      <span>↗</span>
                                    </div>
                                  </div>
                                </a>
                              );
                            })()
                          ) : m.media_key ? (
                            <MediaAttachment
                              chatId={activeChat.id}
                              mediaKey={m.media_key}
                              msgType={m.msg_type}
                              fallbackName={m.content}
                            />
                          ) : (
                            <div className="whitespace-pre-wrap break-words leading-relaxed">{m.content}</div>
                          )}

                          <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] opacity-70">
                            {m.edited_at > 0 && <span>(đã sửa)</span>}
                            <span>{formatTime(m.created_at)}</span>
                            {isMine && <CheckCheck className="w-3 h-3" />}
                          </div>
                        </div>
                      )}

                      {Object.keys(reactions).length > 0 && (
                        <div className="flex gap-1 mt-1 px-1">
                          {Object.entries(reactions).map(([emo, cnt]) => (
                            <span
                              key={emo}
                              className="px-2 py-0.5 rounded-full hg-glass-bar border text-[11px] shadow-sm"
                            >
                              {emo} {cnt}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* FLOATING GLASS ACTION DOCK */}
                      <div
                        className={`${
                          selectedMsgId === m.id ? "flex" : "hidden group-hover:flex"
                        } items-center gap-1 mt-1.5 px-2.5 py-1 rounded-full hg-glass-bar border shadow-xl text-xs hg-text-muted animate-hg-fade`}
                      >
                        {["👍", "❤️", "😂"].map((emo) => (
                          <button
                            key={emo}
                            onClick={async () => {
                              const res = await apiFetch<{ reactions_json: string }>(
                                `/api/messages/${m.id}/react`,
                                { method: "POST", body: JSON.stringify({ emoji: emo }) }
                              );
                              setMessages((prev) =>
                                prev.map((x) =>
                                  x.id === m.id ? { ...x, reactions_json: res.reactions_json } : x
                                )
                              );
                              broadcastRoom({
                                type: "message_reacted",
                                msg_id: m.id,
                                reactions_json: res.reactions_json,
                              });
                            }}
                            className="px-1 hover:scale-125 active:scale-95 transition-transform duration-150"
                          >
                            {emo}
                          </button>
                        ))}
                        <span className="w-px h-3.5 bg-white/[0.1] mx-0.5" />
                        <button
                          onClick={() => setReplyTo(m)}
                          title="Trả lời"
                          className="p-1 rounded-full hover:bg-white/[0.08] hover:hg-text-main transition"
                        >
                          <Reply className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const res = await apiFetch<{ is_pinned: number }>(
                              `/api/messages/${m.id}/pin`,
                              { method: "POST" }
                            );
                            setMessages((prev) =>
                              prev.map((x) =>
                                x.id === m.id ? { ...x, is_pinned: res.is_pinned } : x
                              )
                            );
                            broadcastRoom({
                              type: "message_pinned",
                              msg_id: m.id,
                              is_pinned: res.is_pinned,
                            });
                          }}
                          title="Ghim"
                          className="p-1 rounded-full hover:bg-white/[0.08] hover:text-amber-400 transition"
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                        {isMine && m.msg_type === "text" && (
                          <button
                            onClick={() => {
                              setEditingMsg(m);
                              setDraftText(m.content);
                            }}
                            title="Chỉnh sửa"
                            className="p-1 rounded-full hover:bg-white/[0.08] hover:text-indigo-400 transition"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {isMine && m.msg_type !== "revoked" && (
                          <button
                            onClick={async () => {
                              await apiFetch(`/api/messages/${m.id}`, { method: "DELETE" });
                              setMessages((prev) =>
                                prev.map((x) => {
                                  if (x.id !== m.id) return x;
                                  const nextMsg = {
                                    ...x,
                                    msg_type: "revoked",
                                    content: "Tin nhắn đã được thu hồi",
                                    media_key: "",
                                  };
                                  upsertCachedMessage(nextMsg).catch(() => {});
                                  return nextMsg;
                                })
                              );
                              broadcastRoom({ type: "message_deleted", msg_id: m.id });
                            }}
                            title="Thu hồi"
                            className="p-1 rounded-full hover:bg-white/[0.08] hover:text-rose-400 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {isMine && (readersByMsgId.get(m.id)?.length || 0) > 0 && (
                        <div className="mt-0.5 px-1.5 text-[10px] text-indigo-400/90 font-medium">
                          {activeChat.chat_type === "direct"
                            ? "Đã xem"
                            : `Đã xem: ${readersByMsgId.get(m.id)!.join(", ")}`}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={msgEndRef} />
              </div>

              {showScrollDown && (
                <div className="relative z-10 flex justify-end px-4 sm:px-6 pointer-events-none">
                  <button
                    type="button"
                    onClick={() => msgEndRef.current?.scrollIntoView({ behavior: "smooth" })}
                    title="Cuộn xuống tin nhắn mới nhất"
                    className="pointer-events-auto mb-1.5 w-9 h-9 rounded-full hg-glass-bar border shadow-xl flex items-center justify-center text-indigo-400 hover:scale-105 transition hg-press"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* FLOATING CAPSULE COMPOSER */}
              <div className="px-3 sm:px-5 pt-1 pb-2.5 sm:pb-4 hg-safe-bottom z-10">
                <div className="max-w-4xl mx-auto space-y-2 relative">
                  {showEmojiPicker && (
                    <div className="p-2.5 rounded-2xl hg-modal-surface border shadow-2xl grid grid-cols-8 gap-1 w-72 max-w-full animate-hg-modal">
                      {[
                        "😀", "😂", "🥰", "😍", "🤣", "😊", "😎", "🥳",
                        "😭", "😡", "🤔", "🙏", "👍", "👎", "❤️", "🔥",
                        "🎉", "✨", "💯", "👌", "🤝", "👏", "💪", "🫶",
                        "☕", "🍻", "🚀", "⚡", "✅", "❌", "📌", "💡",
                      ].map((emo) => (
                        <button
                          key={emo}
                          type="button"
                          onClick={() => {
                            setDraftText((prev) => `${prev}${emo}`);
                            setShowEmojiPicker(false);
                          }}
                          className="h-8 rounded-xl hover:bg-white/[0.1] flex items-center justify-center text-base transition hover:scale-110 active:scale-95"
                        >
                          {emo}
                        </button>
                      ))}
                    </div>
                  )}
                  {uploading && (
                    <div className="px-3.5 py-2 rounded-2xl hg-glass-bar border space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-indigo-300 font-medium">
                        <span>Đang mã hóa & tải tệp lên đám mây...</span>
                        <span>{uploadProgress !== null ? `${uploadProgress}%` : "..."}</span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-blue-500 to-indigo-500 transition-all duration-150"
                          style={{ width: `${uploadProgress ?? 15}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {(replyTo || editingMsg) && (
                    <div className="px-3.5 py-2 rounded-2xl hg-glass-bar border flex items-center justify-between text-xs animate-hg-fade">
                      <span className="truncate text-indigo-300 font-medium">
                        {editingMsg
                          ? `Đang sửa: ${editingMsg.content}`
                          : `Đang trả lời: ${replyTo ? formatMessagePreview(replyTo) : ""}`}
                      </span>
                      <button
                        onClick={() => {
                          setReplyTo(null);
                          setEditingMsg(null);
                          setDraftText("");
                        }}
                        className="hg-text-muted hover:hg-text-main ml-2"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  <form
                    onSubmit={(e) => handleSendMessage(e)}
                    className="flex items-center gap-1.5 p-1.5 rounded-2xl hg-composer-capsule"
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadBlobToR2(f, f.name, f.type);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                      title="Gửi ảnh, video hoặc tệp (tối đa 500MB)"
                      className="w-9 h-9 rounded-xl hover:bg-white/[0.07] hg-text-muted hover:hg-text-main flex items-center justify-center shrink-0 transition hg-press"
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleRecordAudio}
                      title={recording ? "Dừng & gửi ghi âm" : "Ghi âm tin nhắn thoại"}
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition hg-press ${
                        recording
                          ? "bg-rose-600 text-white animate-pulse"
                          : "hover:bg-white/[0.07] hg-text-muted hover:hg-text-main"
                      }`}
                    >
                      {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    </button>
                    {gpsEnabled && (
                      <button
                        type="button"
                        onClick={handleShareLocation}
                        title="Chia sẻ vị trí GPS"
                        className="hidden sm:flex w-9 h-9 rounded-xl hover:bg-white/[0.07] hg-text-muted hover:hg-text-main items-center justify-center shrink-0 transition hg-press"
                      >
                        <MapPin className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowEmojiPicker((v) => !v)}
                      title="Chèn biểu tượng cảm xúc"
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition hg-press ${
                        showEmojiPicker
                          ? "bg-indigo-500/20 text-indigo-400"
                          : "hover:bg-white/[0.07] hg-text-muted hover:hg-text-main"
                      }`}
                    >
                      <Smile className="w-4 h-4" />
                    </button>

                    <input
                      value={draftText}
                      onChange={(e) => {
                        setDraftText(e.target.value);
                        broadcastRoom({
                          type: "typing",
                          user_id: me?.id,
                          display_name: me?.display_name,
                        });
                      }}
                      placeholder={uploading ? "Đang mã hóa & tải tệp lên..." : "Nhập tin nhắn mã hóa đầu cuối..."}
                      className="flex-1 min-w-0 px-2.5 py-2 bg-transparent text-base sm:text-sm hg-text-main placeholder:hg-text-muted focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="h-9 px-3.5 sm:px-4 rounded-xl hg-btn-primary font-semibold flex items-center justify-center gap-1.5 shrink-0"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </div>
              </div>
            </>
          )}
        </main>

        {/* RIGHT ROOM DRAWER: TÌM KIẾM & KHO LƯU TRỮ PHÒNG CHAT */}
        {activeChat && showRoomDrawer && (
          <aside className="fixed inset-0 z-30 md:static md:z-auto w-full md:w-80 lg:w-96 border-l hg-sidebar flex flex-col shrink-0 animate-hg-fade">
            <div className="px-4 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-2 hg-safe-top">
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpen className="w-4 h-4 text-indigo-400 shrink-0" />
                <span className="font-bold text-sm hg-text-main truncate">Kho lưu trữ & Tìm kiếm</span>
              </div>
              <button
                type="button"
                onClick={() => setShowRoomDrawer(false)}
                className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center shrink-0"
                aria-label="Đóng ngăn kéo"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-3 pt-3">
              <div className="grid grid-cols-4 gap-1 p-1 rounded-2xl hg-segmented text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setRoomDrawerTab("media")}
                  className={`py-1.5 px-1 rounded-xl flex items-center justify-center gap-1 transition hg-press ${
                    roomDrawerTab === "media" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Ảnh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRoomDrawerTab("files")}
                  className={`py-1.5 px-1 rounded-xl flex items-center justify-center gap-1 transition hg-press ${
                    roomDrawerTab === "files" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Tệp</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRoomDrawerTab("search")}
                  className={`py-1.5 px-1 rounded-xl flex items-center justify-center gap-1 transition hg-press ${
                    roomDrawerTab === "search" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Tìm</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRoomDrawerTab("members")}
                  className={`py-1.5 px-1 rounded-xl flex items-center justify-center gap-1 transition hg-press ${
                    roomDrawerTab === "members" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Phòng</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {roomDrawerTab === "search" && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 hg-text-muted absolute left-3.5 top-2.5" />
                    <input
                      autoFocus
                      value={roomSearchQuery}
                      onChange={(e) => setRoomSearchQuery(e.target.value)}
                      placeholder="Nhập từ khóa tin nhắn..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl hg-input text-xs"
                    />
                  </div>
                  {(() => {
                    const q = roomSearchQuery.trim().toLowerCase();
                    if (!q) {
                      return (
                        <div className="text-center text-xs hg-text-muted py-8">
                          Gõ từ khóa để tìm nhanh trong {messages.length} tin nhắn đã tải.
                        </div>
                      );
                    }
                    const hits = messages
                      .filter(
                        (m) =>
                          (m.msg_type === "text" || m.msg_type === "file") &&
                          m.content.toLowerCase().includes(q)
                      )
                      .reverse();
                    if (hits.length === 0) {
                      return (
                        <div className="text-center text-xs hg-text-muted py-8">
                          Không tìm thấy tin nhắn nào khớp với "{roomSearchQuery}".
                        </div>
                      );
                    }
                    return hits.map((h) => (
                      <div key={h.id} className="p-2.5 rounded-2xl hg-group-card space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-indigo-400">
                            {h.sender_id === me?.id ? "Bạn" : memberNameMap.get(h.sender_id) || "Thành viên"}
                          </span>
                          <span className="hg-text-muted">{formatTime(h.created_at)}</span>
                        </div>
                        <div className="text-xs hg-text-main break-words line-clamp-3">{h.content}</div>
                      </div>
                    ));
                  })()}
                </div>
              )}

              {roomDrawerTab === "media" && (() => {
                const mediaMsgs = [...messages]
                  .reverse()
                  .filter((m) => (m.msg_type === "image" || m.msg_type === "video") && m.media_key);
                if (mediaMsgs.length === 0) {
                  return (
                    <div className="text-center text-xs hg-text-muted py-10">
                      Chưa có hình ảnh hoặc video nào được gửi trong cuộc trò chuyện này.
                    </div>
                  );
                }
                return (
                  <div className="space-y-3">
                    {mediaMsgs.map((m) => (
                      <div key={m.id} className="p-2.5 rounded-2xl hg-group-card space-y-1">
                        <div className="flex items-center justify-between text-[10px] hg-text-muted">
                          <span>{m.sender_id === me?.id ? "Bạn" : memberNameMap.get(m.sender_id) || "Thành viên"}</span>
                          <span>{formatTime(m.created_at)}</span>
                        </div>
                        <MediaAttachment
                          chatId={activeChat.id}
                          mediaKey={m.media_key}
                          msgType={m.msg_type}
                          fallbackName={m.content}
                        />
                      </div>
                    ))}
                  </div>
                );
              })()}

              {roomDrawerTab === "files" && (() => {
                const fileMsgs = [...messages]
                  .reverse()
                  .filter((m) => (m.msg_type === "file" || m.msg_type === "audio") && m.media_key);
                if (fileMsgs.length === 0) {
                  return (
                    <div className="text-center text-xs hg-text-muted py-10">
                      Chưa có tệp tài liệu hoặc ghi âm nào trong cuộc trò chuyện này.
                    </div>
                  );
                }
                return (
                  <div className="space-y-2.5">
                    {fileMsgs.map((m) => (
                      <div key={m.id} className="p-2.5 rounded-2xl hg-group-card space-y-1">
                        <div className="flex items-center justify-between text-[10px] hg-text-muted">
                          <span>{m.sender_id === me?.id ? "Bạn" : memberNameMap.get(m.sender_id) || "Thành viên"}</span>
                          <span>{formatTime(m.created_at)}</span>
                        </div>
                        <MediaAttachment
                          chatId={activeChat.id}
                          mediaKey={m.media_key}
                          msgType={m.msg_type}
                          fallbackName={m.content}
                        />
                      </div>
                    ))}
                  </div>
                );
              })()}

              {roomDrawerTab === "members" && (
                <div className="space-y-3">
                  <div className="p-3 rounded-2xl hg-group-card space-y-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted">
                      Cài đặt phòng chat
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="hg-text-sub">Tự hủy tin nhắn</span>
                      <select
                        value={activeChat.retention_days}
                        onChange={async (e) => {
                          const days = Number(e.target.value);
                          await apiFetch(`/api/chats/${activeChat.id}/retention`, {
                            method: "PUT",
                            body: JSON.stringify({ retention_days: days }),
                          });
                          loadChats().catch(() => {});
                          showNotice(`Đã đặt tự hủy sau ${days === 1 ? "24 giờ" : `${days} ngày`}`);
                        }}
                        className="px-2.5 py-1.5 rounded-xl hg-input text-xs font-medium cursor-pointer"
                      >
                        <option value={1}>24 giờ</option>
                        <option value={7}>7 ngày</option>
                        <option value={29}>29 ngày</option>
                      </select>
                    </div>
                    {activeChat.chat_type !== "direct" && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(activeChat.invite_code);
                          showNotice(`Đã sao chép mã mời: ${activeChat.invite_code}`);
                        }}
                        className="w-full py-2 px-3 rounded-xl hg-btn-secondary text-xs font-semibold text-indigo-400 flex items-center justify-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" /> Sao chép mã mời: {activeChat.invite_code}
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1">
                      Thành viên ({members.length})
                    </div>
                    {members.map((mem) => (
                      <div key={mem.user_id} className="p-2.5 rounded-2xl hg-group-card flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold hg-text-main truncate">
                            {mem.display_name} {mem.user_id === me?.id ? "(Bạn)" : ""}
                          </div>
                          <div className="text-[11px] hg-text-muted font-mono truncate">{mem.username}</div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-indigo-500/12 text-indigo-400 text-[10px] font-semibold shrink-0">
                          {mem.role === "owner" ? "Chủ phòng" : "Thành viên"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}

        {/* CREATE GROUP MODAL */}
        {showNewGroup && (
          <div
            className="fixed inset-0 z-40 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-hg-fade"
            onClick={() => setShowNewGroup(false)}
          >
            <form
              onSubmit={handleCreateGroup}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-3xl hg-modal-surface p-5 space-y-4 hg-safe-bottom animate-hg-modal"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold hg-text-main text-sm">Tạo Nhóm hoặc Kênh mới</h3>
                <button
                  type="button"
                  onClick={() => setShowNewGroup(false)}
                  className="w-7 h-7 rounded-full hg-btn-secondary flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl hg-segmented text-xs">
                <button
                  type="button"
                  onClick={() => setGroupType("group")}
                  className={`py-2 rounded-xl font-semibold transition hg-press ${
                    groupType === "group" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  Nhóm trò chuyện
                </button>
                <button
                  type="button"
                  onClick={() => setGroupType("channel")}
                  className={`py-2 rounded-xl font-semibold transition hg-press ${
                    groupType === "channel" ? "hg-tab-active" : "hg-text-muted"
                  }`}
                >
                  Kênh thông báo
                </button>
              </div>
              <input
                required
                value={groupTitle}
                onChange={(e) => setGroupTitle(e.target.value)}
                placeholder="Tên nhóm / kênh..."
                className="w-full px-3.5 py-2.5 rounded-xl hg-input text-sm"
              />
              <div className="max-h-40 overflow-y-auto space-y-1.5 rounded-2xl hg-group-card p-3">
                <div className="text-[11px] font-medium hg-text-muted">Thêm bạn bè vào nhóm:</div>
                {contacts.map((c) => (
                  <label key={c.user_id} className="flex items-center gap-2.5 text-xs hg-text-sub py-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedMemberIds.includes(c.user_id)}
                      onChange={(e) =>
                        setSelectedMemberIds((prev) =>
                          e.target.checked
                            ? [...prev, c.user_id]
                            : prev.filter((id) => id !== c.user_id)
                        )
                      }
                      className="rounded accent-indigo-500"
                    />
                    <span>
                      {c.display_name} ({c.username})
                    </span>
                  </label>
                ))}
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl hg-btn-primary font-semibold text-xs"
              >
                Tạo ngay
              </button>
            </form>
          </div>
        )}

        {showSettings && me && (
          <SettingsModal
            user={me}
            settings={settings}
            devices={devices}
            currentDeviceId={currentDeviceId}
            onClose={() => {
              setShowSettings(false);
            }}
            onRefresh={loadMe}
          />
        )}

        {callState && (
          <CallModal
            callId={callState.callId || ""}
            chatId={callState.chatId}
            chatTitle={callState.chatTitle}
            video={callState.video}
            isIncoming={callState.isIncoming}
            autoAnswer={callState.autoAnswer}
            initialOffer={callState.initialOffer}
            signalQueue={callSignals}
            onConsumeSignals={(upToId) =>
              setCallSignals((prev) => prev.filter((s) => s.id > upToId))
            }
            sendSignal={broadcastRoom}
            onClose={(reason) => {
              markCallEnded(callState.chatId, callState.callId);
              notifyAndroidCallCleanup(callState.chatId, callState.callId);
              setCallState(null);
              setCallSignals([]);
              if (reason) showNotice(reason);
            }}
          />
        )}

        {lightboxState && (
          <MediaLightbox
            items={lightboxState.items}
            index={lightboxState.index}
            onClose={() => setLightboxState(null)}
            onChangeIndex={(next) => setLightboxState((prev) => (prev ? { ...prev, index: next } : null))}
          />
        )}
      </div>
    </>
  );
}

export default App;
