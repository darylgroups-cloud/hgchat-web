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
import { getWsBaseUrl, formatTime, formatMessagePreview, parseCallRecord, notifyAndroidCallCleanup } from "./lib/appHelpers";
import { MediaAttachment } from "./components/MediaAttachment";
import { SafetyModal } from "./components/SafetyModal";
import { RoomDrawer } from "./components/RoomDrawer";
import { CreateGroupModal } from "./components/CreateGroupModal";
import { AuthLoginView, PinLockView, TwoFaVerifyView } from "./components/AuthGateViews";
import { AppSidebar } from "./components/AppSidebar";
import { ChatMainArea } from "./components/ChatMainArea";
import { useAppActions } from "./hooks/useAppActions";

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
            onOpenSafetyModal: () => {
              setShowSafetyModal(true);
              setSafetyCode("Đang tính mã xác minh khóa...");
              computeChatSafetyFingerprint(activeChatId, me?.id || "")
                .then((code) => setSafetyCode(code))
                .catch((err) =>
                  setSafetyCode(err?.message || "Lỗi đồng bộ khóa — không thể tính mã xác minh")
                );
            },
            onTrustChangedKeys: () => {
              trustChangedKeysForChat(activeChatId)
                .then(() => {
                  setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
                  showNotice("Đã xác minh và cập nhật khóa thiết bị mới");
                })
                .catch(() => {});
            },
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
