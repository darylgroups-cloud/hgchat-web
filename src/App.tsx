import { inspectTextForMaliciousLinks } from "./lib/securityGuard";
import { KeepAlivePane } from "./components/KeepAlivePane";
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
import { clearE2eeMemory, evictRoomKey } from "./lib/e2ee";
import { cacheChats, cacheContacts, clearOfflineCache, getCachedChats, getCachedContacts, requestPersistentStorage, upsertCachedMessage } from "./lib/offlineDb";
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
import { SettingsModal } from "./features/settings/SettingsModal";
import { LegalModal } from "./components/LegalModal";
import { notifyAndroidCallCleanup } from "./lib/appHelpers";
import { MediaAttachment } from "./components/MediaAttachment";
import { SafetyModal } from "./components/SafetyModal";
import { RoomDrawer } from "./components/RoomDrawer";
import { CreateGroupModal } from "./components/CreateGroupModal";
import { AuthLoginView, PinLockView, TwoFaVerifyView } from "./components/AuthGateViews";
import { AppSidebar } from "./components/AppSidebar";
import { ChatMainArea } from "./components/ChatMainArea";
import { useAppActions } from "./hooks/useAppActions";
import { useChatRealtime } from "./hooks/useChatRealtime";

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

  const msgEndRef = useRef<HTMLDivElement | null>(null);
  const msgListRef = useRef<HTMLDivElement | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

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

  const {
    roomE2eeStatus,
    setRoomE2eeStatus,
    showSafetyModal,
    setShowSafetyModal,
    safetyCode,
    skipAutoScrollRef,
    loadOlderMessages,
    flushOfflineOutbox,
    broadcastRoom,
    openSafetyModal,
    trustChangedKeys,
  } = useChatRealtime({
    hasActiveSession,
    requires2FA,
    me,
    activeChatId,
    messages,
    loadingMoreMsgs,
    hasMoreMsgs,
    setMessages,
    setMembers,
    setLoadingMoreMsgs,
    setHasMoreMsgs,
    setPeerTypingName,
    setActiveChatId,
    setMobileMenuOpen,
    setShowEmojiPicker,
    setRoomSearchQuery,
    setShowScrollDown,
    setShowRoomDrawer,
    setCallState,
    setCallSignals,
    msgListRef,
    callStateRef,
    chatsRef,
    activeChatIdRef,
    mobileMenuOpenRef,
    activeChatTitleRef,
    loadChatsRef,
    loadContactsRef,
    showNoticeRef,
    triggerInAppBannerRef,
    loadChats,
    loadContacts,
    showNotice,
    markCallEnded,
    isStaleCall,
  });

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
      setAuthError("Phiên trên thiết bị này đã bị thu hồi từ xa. Vui lòng đăng nhập lại.");
      showNotice("Thiết bị này đã bị đăng xuất từ xa");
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

  const {
    handleSearchUsers,
    handleSendFriendRequest,
    handleAcceptFriend,
    handleRemoveContact,
    handleOpenDirectChat,
    handleCreateGroup,
    handleDeleteChat,
    handleJoinByCode,
    handleSendMessage,
    uploadBlobToR2,
    handleToggleRecordAudio,
    parseLocationPayload,
    handleShareLocation,
    handleStartCall,
  } = useAppActions({
    me,
    settings,
    activeChatId,
    activeChat,
    members,
    draftText,
    setDraftText,
    editingMsg,
    setEditingMsg,
    replyTo,
    setReplyTo,
    groupType,
    groupTitle,
    setGroupTitle,
    selectedMemberIds,
    setSelectedMemberIds,
    inviteCodeInput,
    setInviteCodeInput,
    recording,
    setRecording,
    setUserQuery,
    setSearchResults,
    setChats,
    setMessages,
    setActiveChatId,
    setSidebarTab,
    setMobileMenuOpen,
    setShowNewGroup,
    setSwipedChatId,
    setRoomE2eeStatus,
    setUploading,
    setUploadProgress,
    setCallState,
    openedDirectChatRef,
    activeChatIdRef,
    recorderRef,
    audioChunksRef,
    loadContacts,
    loadChats,
    showNotice,
    broadcastRoom,
  });

  if (!authReady) {
    return (
      <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center">
        <div className="text-sm text-indigo-400 animate-pulse font-semibold">Đang khởi động HG CHAT...</div>
      </div>
    );
  }

  if (!hasActiveSession) {
    return (
      <AuthLoginView
        authError={authError}
        authBusy={authBusy}
        emailInput={emailInput}
        setEmailInput={setEmailInput}
        passInput={passInput}
        setPassInput={setPassInput}
        authMode={authMode}
        setAuthMode={setAuthMode}
        legalTab={legalTab}
        setLegalTab={setLegalTab}
        onGoogleAuth={handleGoogleAuth}
        onEmailAuth={handleEmailAuth}
      />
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
      <PinLockView
        hasPendingCall={Boolean(pendingCall)}
        pinAttempt={pinAttempt}
        onPinChange={(v) => {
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
      />
    );
  }

  if (requires2FA) {
    return (
      <TwoFaVerifyView
        twoFaInput={twoFaInput}
        setTwoFaInput={setTwoFaInput}
        onSubmit={handleVerify2FA}
      />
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
        <SafetyModal
          safetyCode={safetyCode}
          onClose={() => setShowSafetyModal(false)}
          onNotice={showNotice}
        />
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
        <AppSidebar
          mobileMenuOpen={mobileMenuOpen}
          setMobileMenuOpen={setMobileMenuOpen}
          me={me}
          onOpenSettings={() => setShowSettings(true)}
          onLogout={() => logoutSession()}
          pushReady={pushReady}
          showIosPwaHint={isIosSafari() && !isAppInstalledStandalone()}
          onEnablePermissions={handleEnablePermissions}
          sidebarTab={sidebarTab}
          setSidebarTab={setSidebarTab}
          unreadDirectCount={unreadDirectCount}
          unreadGroupCount={unreadGroupCount}
          incomingReqs={incomingReqs}
          outgoingReqs={outgoingReqs}
          chatFilter={chatFilter}
          setChatFilter={setChatFilter}
          onOpenNewGroup={() => setShowNewGroup(true)}
          inviteCodeInput={inviteCodeInput}
          setInviteCodeInput={setInviteCodeInput}
          onJoinByCode={handleJoinByCode}
          filteredChats={filteredChats}
          swipedChatId={swipedChatId}
          setSwipedChatId={setSwipedChatId}
          activeChatId={activeChatId}
          setActiveChatId={setActiveChatId}
          touchStartXRef={touchStartXRef}
          longPressTimerRef={longPressTimerRef}
          onDeleteChat={handleDeleteChat}
          userQuery={userQuery}
          onSearchUsers={handleSearchUsers}
          searchResults={searchResults}
          friendIds={friendIds}
          incomingIds={incomingIds}
          outgoingIds={outgoingIds}
          contacts={contacts}
          onOpenDirectChat={handleOpenDirectChat}
          onAcceptFriend={handleAcceptFriend}
          onSendFriendRequest={handleSendFriendRequest}
          onRemoveContact={handleRemoveContact}
        />

        {/* MAIN CHAT AREA */}
        <ChatMainArea
          mobileMenuOpen={mobileMenuOpen}
          activeChat={activeChat || null}
          onOpenLightbox={setLightboxState}
          headerProps={{
            roomE2eeStatus,
            peerTypingName,
            membersCount: members.length,
            showRoomDrawer,
            pinnedMsg,
            onBackMobile: () => {
              setActiveChatId("");
              setMobileMenuOpen(true);
            },
            onOpenSafetyModal: openSafetyModal,
            onTrustChangedKeys: trustChangedKeys,
            onNotice: showNotice,
            onReloadChats: () => { loadChats().catch(() => {}); },
            onReloadContacts: () => { loadContacts().catch(() => {}); },
            onStartCall: handleStartCall,
            onOpenRoomSearch: () => {
              setRoomDrawerTab("search");
              setShowRoomDrawer(true);
            },
            onToggleRoomDrawer: () => {
              if (showRoomDrawer) {
                setShowRoomDrawer(false);
              } else {
                setRoomDrawerTab("media");
                setShowRoomDrawer(true);
              }
            },
            onLeaveGroup: async () => {
              if (!activeChat) return;
              await apiFetch(`/api/chats/${activeChat.id}/leave`, { method: "POST" });
              await evictRoomKey(activeChat.id);
              setActiveChatId("");
              setMobileMenuOpen(true);
              loadChats().catch(() => {});
            },
            onUnpinMessage: async (msgId) => {
              await apiFetch(`/api/messages/${msgId}/pin`, { method: "POST" });
              setMessages((prev) =>
                prev.map((m) => (m.id === msgId ? { ...m, is_pinned: 0 } : m))
              );
            },
          }}
          messageListProps={{
            meId: me?.id,
            messages,
            setMessages,
            memberNameMap,
            readersByMsgId,
            msgListRef,
            msgEndRef,
            hasMoreMsgs,
            loadingMoreMsgs,
            loadOlderMessages,
            showScrollDown,
            setShowScrollDown,
            selectedMsgId,
            setSelectedMsgId,
            onStartCall: handleStartCall,
            parseLocationPayload,
            broadcastRoom,
            onReplyMessage: (m) => setReplyTo(m),
            onEditMessage: (m) => {
              setEditingMsg(m);
              setDraftText(m.content);
            },
            onCacheMessage: (nextMsg) => {
              upsertCachedMessage(nextMsg).catch(() => {});
            },
          }}
          composerProps={{
            me,
            draftText,
            setDraftText,
            showEmojiPicker,
            setShowEmojiPicker,
            uploading,
            uploadProgress,
            replyTo,
            editingMsg,
            onCancelReplyOrEdit: () => {
              setReplyTo(null);
              setEditingMsg(null);
              setDraftText("");
            },
            onSendMessage: handleSendMessage,
            fileInputRef,
            onUploadFile: (f) => uploadBlobToR2(f, f.name, f.type),
            recording,
            onToggleRecordAudio: handleToggleRecordAudio,
            gpsEnabled,
            onShareLocation: handleShareLocation,
            broadcastRoom,
          }}
        />

        {/* RIGHT ROOM DRAWER: TÌM KIẾM & KHO LƯU TRỮ PHÒNG CHAT */}
        {activeChat && showRoomDrawer && (
          <RoomDrawer
            activeChat={activeChat}
            meId={me?.id}
            messages={messages}
            members={members}
            memberNameMap={memberNameMap}
            roomDrawerTab={roomDrawerTab}
            setRoomDrawerTab={setRoomDrawerTab}
            roomSearchQuery={roomSearchQuery}
            setRoomSearchQuery={setRoomSearchQuery}
            onClose={() => setShowRoomDrawer(false)}
            onReloadChats={() => { loadChats().catch(() => {}); }}
            onNotice={showNotice}
          />
        )}

        {/* CREATE GROUP MODAL */}
        {showNewGroup && (
          <CreateGroupModal
            groupType={groupType}
            setGroupType={setGroupType}
            groupTitle={groupTitle}
            setGroupTitle={setGroupTitle}
            contacts={contacts}
            selectedMemberIds={selectedMemberIds}
            setSelectedMemberIds={setSelectedMemberIds}
            onSubmit={handleCreateGroup}
            onClose={() => setShowNewGroup(false)}
          />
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
            onReloadContacts={() => {
              loadContacts().catch(() => {});
            }}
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
