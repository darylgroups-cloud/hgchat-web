import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ensureSessionClaimed, getDeviceId, handleSessionKicked, resolveActiveAuthToken } from "../lib/api";
import { formatMessagePreview, getWsBaseUrl, notifyAndroidCallCleanup, parseCallRecord } from "../lib/appHelpers";
import { forceStopAllCallAudio } from "../lib/callTones";
import {
  computeChatSafetyFingerprint,
  decryptMessageForChat,
  E2EE_TEXT_PREFIX,
  E2EE_TEXT_PREFIX_V2,
  E2EE_TEXT_PREFIX_V3,
  encryptMessageForChat,
  forceResyncRoomKey,
  getOrCreateRoomKey,
  getRoomE2eeStatus,
  RoomE2eeStatus,
  rotateRoomKeyForChat,
  trustChangedKeysForChat,
} from "../lib/e2ee";
import { HgOpcode, HgProtoSocket } from "../lib/hgProto";
import {
  cacheMessages,
  getCachedMessages,
  getOutboxItems,
  removeOutboxItem,
  upsertCachedMessage,
} from "../lib/offlineDb";
import { CallSignalPacket } from "../features/call/CallModal";
import { ChatMemberItem, ChatMessage, ChatRoomItem } from "../types/chat";

export interface RealtimeCallState {
  callId?: string;
  chatId: string;
  chatTitle: string;
  video: boolean;
  isIncoming: boolean;
  autoAnswer: boolean;
  initialOffer: RTCSessionDescriptionInit | null;
}

interface UseChatRealtimeParams {
  hasActiveSession: boolean;
  requires2FA: boolean;
  me: { id: string } | null;
  activeChatId: string;
  messages: ChatMessage[];
  loadingMoreMsgs: boolean;
  hasMoreMsgs: boolean;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setMembers: React.Dispatch<React.SetStateAction<ChatMemberItem[]>>;
  setLoadingMoreMsgs: (v: boolean) => void;
  setHasMoreMsgs: (v: boolean) => void;
  setPeerTypingName: (v: string) => void;
  setActiveChatId: (id: string) => void;
  setMobileMenuOpen: (v: boolean) => void;
  setShowEmojiPicker: (v: boolean) => void;
  setRoomSearchQuery: (v: string) => void;
  setShowScrollDown: (v: boolean) => void;
  setShowRoomDrawer: (v: boolean) => void;
  setCallState: React.Dispatch<React.SetStateAction<RealtimeCallState | null>>;
  setCallSignals: React.Dispatch<React.SetStateAction<CallSignalPacket[]>>;
  msgListRef: { readonly current: HTMLDivElement | null };
  callStateRef: { readonly current: any };
  chatsRef: { readonly current: ChatRoomItem[] };
  activeChatIdRef: { readonly current: string };
  mobileMenuOpenRef: { readonly current: boolean };
  activeChatTitleRef: { readonly current: string };
  loadChatsRef: { readonly current: () => Promise<unknown> };
  loadContactsRef: { readonly current: () => Promise<void> };
  showNoticeRef: { readonly current: (text: string) => void };
  triggerInAppBannerRef: {
    readonly current: (info: { title: string; body: string; chatId?: string; tab?: "contacts" }) => void;
  };
  loadChats: () => Promise<unknown>;
  loadContacts: () => Promise<void>;
  showNotice: (text: string) => void;
  markCallEnded: (chatId?: string, callId?: string) => void;
  isStaleCall: (chatId?: string, callId?: string) => boolean;
}

export function useChatRealtime(params: UseChatRealtimeParams) {
  const {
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
  } = params;

  const [roomE2eeStatus, setRoomE2eeStatus] = useState<RoomE2eeStatus>("none");
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [safetyCode, setSafetyCode] = useState("");

  const chatWsRef = useRef<HgProtoSocket | null>(null);
  const inboxWsRef = useRef<HgProtoSocket | null>(null);
  const sigSeqRef = useRef(1);
  const skipAutoScrollRef = useRef(false);
  const typingTimerRef = useRef<number | null>(null);

  const decryptChatMessage = useCallback(async (chatId: string, msg: ChatMessage): Promise<ChatMessage> => {
    if (
      !msg?.content ||
      (!msg.content.startsWith(E2EE_TEXT_PREFIX) &&
        !(msg.content.startsWith(E2EE_TEXT_PREFIX_V3) || msg.content.startsWith(E2EE_TEXT_PREFIX_V2)))
    ) {
      return msg;
    }
    const plain = await decryptMessageForChat(chatId, msg.content);
    return { ...msg, content: plain };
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
            chatWsRef.current?.send(HgOpcode.MSG_BIN, {
              type: "read_receipt",
              user_id: me.id,
              last_read_msg_id: lastId,
            });
          }
        })
        .catch(() => {});
    }
  }, [me?.id, decryptChatMessage, setHasMoreMsgs, setMessages, setMembers]);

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
  }, [activeChatId, loadingMoreMsgs, hasMoreMsgs, messages, decryptChatMessage, msgListRef, setLoadingMoreMsgs, setHasMoreMsgs, setMessages]);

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
          if (
            !enc.encrypted ||
            (!enc.content.startsWith(E2EE_TEXT_PREFIX) &&
              !(enc.content.startsWith(E2EE_TEXT_PREFIX_V3) || enc.content.startsWith(E2EE_TEXT_PREFIX_V2)))
          ) {
            throw new Error("Chặn gửi tin nhắn ngoại tuyến chưa được mã hóa E2EE");
          }
          wireContent = enc.content;
        }
        const res = await apiFetch<{ message: ChatMessage }>(`/api/chats/${item.chat_id}/messages`, {
          method: "POST",
          body: JSON.stringify({
            content: wireContent,
            msg_type: item.msg_type,
            reply_to_id: item.reply_to_id || "",
            media_key: item.media_key || "",
          }),
        });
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
  }, [loadChats, activeChatIdRef, setMessages]);

  useEffect(() => {
    const onKeysRestored = () => {
      if (activeChatIdRef.current) {
        loadChatDetail(activeChatIdRef.current).catch(() => {});
      }
    };
    window.addEventListener("hg_e2ee_keys_updated", onKeysRestored);
    return () => window.removeEventListener("hg_e2ee_keys_updated", onKeysRestored);
  }, [loadChatDetail, activeChatIdRef]);

  useEffect(() => {
    if (!hasActiveSession || requires2FA || !me?.id) return;
    let cancelled = false;
    let retryTimer: number | null = null;

    const connectInbox = async () => {
      try {
        await ensureSessionClaimed();
        const token = await resolveActiveAuthToken();
        if (!token || cancelled) return;
        try {
          (window as unknown as { HgAndroid?: { setAuthToken?: (t: string) => void } }).HgAndroid?.setAuthToken?.(token);
        } catch {}
        if (cancelled) return;
        const isThisDeviceKicked = (pkt: { revoked_device_id?: string; active_device_id?: string }) => {
          const myDev = getDeviceId();
          if (pkt.revoked_device_id) return pkt.revoked_device_id === myDev;
          if (pkt.active_device_id) return pkt.active_device_id !== myDev;
          return true;
        };
        const sock = new HgProtoSocket(
          `${getWsBaseUrl()}/ws/inbox?uid=${encodeURIComponent(me.id)}&device_id=${encodeURIComponent(getDeviceId())}`,
          async (pkt) => {
            if (pkt.type === "session_kicked" && isThisDeviceKicked(pkt)) {
              cancelled = true;
              sock.close();
              handleSessionKicked();
              return;
            }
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
            if (pkt.type === "e2ee_key_request" && pkt.chat_id) {
              const myDev = getDeviceId();
              const isOtherDev = pkt.sender_device_id
                ? String(pkt.sender_device_id) !== myDev
                : pkt.sender_id !== me.id;
              if (isOtherDev) {
                forceResyncRoomKey(pkt.chat_id).catch(() => {});
              }
              return;
            }
            if (pkt.type === "e2ee_key_updated" && pkt.chat_id) {
              const myDev = getDeviceId();
              const isOtherDev = pkt.sender_device_id
                ? String(pkt.sender_device_id) !== myDev
                : pkt.sender_id !== me.id;
              if (isOtherDev) {
                getOrCreateRoomKey(pkt.chat_id)
                  .then(() => {
                    if (pkt.chat_id === activeChatIdRef.current) {
                      setRoomE2eeStatus(getRoomE2eeStatus(pkt.chat_id));
                    }
                  })
                  .catch(() => {});
              }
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
                  body: JSON.stringify({
                    chat_id: pkt.chat_id,
                    call_id: pkt.call_id,
                    video: Boolean(pkt.video),
                    busy: true,
                  }),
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
            } else if (
              (pkt.event === "call_busy" || pkt.event === "call_declined" || pkt.event === "call_ended") &&
              pkt.chat_id
            ) {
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
              else if (pkt.event === "call_declined") {
                forceStopAllCallAudio();
                showNoticeRef.current(`${who} đã từ chối cuộc gọi`);
              } else if (hadCall) {
                showNoticeRef.current("Cuộc gọi đã kết thúc");
              }
            } else if (
              pkt.event === "friend_request" ||
              pkt.event === "friend_accepted" ||
              pkt.event === "friend_updated"
            ) {
              loadContactsRef.current().catch(() => {});
              loadChatsRef.current().catch(() => {});
              if (pkt.event === "friend_request") {
                triggerInAppBannerRef.current({
                  title: "Lời mời kết bạn",
                  body: `${pkt.sender_name || "Ai đó"} đã gửi lời mời kết bạn`,
                  tab: "contacts",
                });
              } else if (pkt.event === "friend_accepted") {
                triggerInAppBannerRef.current({
                  title: "Kết bạn thành công",
                  body: `${pkt.sender_name || "Bạn mới"} đã đồng ý kết bạn`,
                  tab: "contacts",
                });
              }
            }
          },
          (ev) => {
            if (ev?.code === 4001 && String(ev.reason || "").toLowerCase().includes("session_kicked")) {
              cancelled = true;
              handleSessionKicked();
              return;
            }
            if (!cancelled) {
              retryTimer = window.setTimeout(connectInbox, 1200);
            }
          },
          async () => {
            const t = await resolveActiveAuthToken();
            return t ? { type: "auth", token: t, device_id: getDeviceId() } : null;
          }
        );
        inboxWsRef.current = sock;
      } catch {}
    };

    connectInbox();
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      inboxWsRef.current?.close();
    };
  }, [
    hasActiveSession,
    requires2FA,
    me?.id,
    decryptChatMessage,
    isStaleCall,
    markCallEnded,
    activeChatIdRef,
    mobileMenuOpenRef,
    callStateRef,
    chatsRef,
    loadChatsRef,
    loadContactsRef,
    showNoticeRef,
    triggerInAppBannerRef,
    setMessages,
    setActiveChatId,
    setMobileMenuOpen,
    setCallState,
    setCallSignals,
  ]);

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
            if (pkt.type === "session_kicked") {
              const myDev = getDeviceId();
              const kicked = pkt.revoked_device_id
                ? pkt.revoked_device_id === myDev
                : pkt.active_device_id
                ? pkt.active_device_id !== myDev
                : true;
              if (kicked) {
                cancelled = true;
                sock.close();
                handleSessionKicked();
                return;
              }
            }
            if (pkt.type === "chat_message" && pkt.message) {
              const decMsg = await decryptChatMessage(activeChatId, pkt.message);
              upsertCachedMessage(decMsg).catch(() => {});
              setMessages((prev) => (prev.some((m) => m.id === decMsg.id) ? prev : [...prev, decMsg]));
              loadChats().catch(() => {});
              if (decMsg.sender_id !== me?.id) {
                apiFetch(`/api/chats/${activeChatId}/read`, {
                  method: "POST",
                  body: JSON.stringify({ last_read_msg_id: decMsg.id }),
                })
                  .then(() => {
                    if (me?.id) {
                      chatWsRef.current?.send(HgOpcode.MSG_BIN, {
                        type: "read_receipt",
                        user_id: me.id,
                        last_read_msg_id: decMsg.id,
                      });
                    }
                  })
                  .catch(() => {});
              }
            } else if (pkt.type === "message_edited" && pkt.message) {
              const decMsg = await decryptChatMessage(activeChatId, pkt.message);
              upsertCachedMessage(decMsg).catch(() => {});
              setMessages((prev) => prev.map((m) => (m.id === decMsg.id ? decMsg : m)));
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
                prev.map((m) => (m.id === pkt.msg_id ? { ...m, is_pinned: pkt.is_pinned } : m))
              );
            } else if (pkt.type === "message_reacted" && pkt.msg_id) {
              setMessages((prev) =>
                prev.map((m) => (m.id === pkt.msg_id ? { ...m, reactions_json: pkt.reactions_json } : m))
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
            } else if (
              pkt.type === "e2ee_key_request" &&
              (pkt.sender_device_id ? String(pkt.sender_device_id) !== getDeviceId() : pkt.sender_id !== me?.id)
            ) {
              forceResyncRoomKey(activeChatId)
                .then((ok) => {
                  if (ok) {
                    setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
                    sock.send(HgOpcode.MSG_BIN, {
                      type: "e2ee_key_updated",
                      chat_id: activeChatId,
                      sender_device_id: getDeviceId(),
                    });
                  }
                })
                .catch(() => {});
            } else if (
              pkt.type === "e2ee_key_updated" &&
              (pkt.sender_device_id ? String(pkt.sender_device_id) !== getDeviceId() : pkt.sender_id !== me?.id)
            ) {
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
                  else if (pkt.type === "call_declined") {
                    forceStopAllCallAudio();
                    showNoticeRef.current("Người nhận đã từ chối cuộc gọi");
                  } else {
                    showNoticeRef.current("Cuộc gọi đã kết thúc");
                  }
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
          (ev) => {
            if (ev?.code === 4001 && String(ev.reason || "").toLowerCase().includes("session_kicked")) {
              cancelled = true;
              handleSessionKicked();
              return;
            }
            if (!cancelled) {
              const fastUntil = (window as unknown as { __hgFastReconnectUntil?: number }).__hgFastReconnectUntil || 0;
              retryTimer = window.setTimeout(connectRoom, Date.now() < fastUntil ? 100 : 1000);
            }
          },
          async () => {
            const t = await resolveActiveAuthToken();
            return t ? { type: "auth", token: t, device_id: getDeviceId() } : null;
          }
        );
        chatWsRef.current = sock;
        const onRoomWsOpen = () => {
          window.dispatchEvent(new Event("hg-ws-open"));
          const targetChatId = activeChatIdRef.current || activeChatId;
          if (!targetChatId) return;
          if (getRoomE2eeStatus(targetChatId) !== "verified") {
            sock.send(HgOpcode.MSG_BIN, { type: "e2ee_key_request", chat_id: targetChatId });
          }
        };
        if (sock.ws) {
          if (sock.ws.readyState === WebSocket.OPEN) {
            onRoomWsOpen();
          } else {
            sock.ws.addEventListener("open", onRoomWsOpen, { once: true });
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
  }, [
    hasActiveSession,
    activeChatId,
    requires2FA,
    me?.id,
    loadChatDetail,
    loadChats,
    decryptChatMessage,
    isStaleCall,
    markCallEnded,
    activeChatIdRef,
    activeChatTitleRef,
    callStateRef,
    chatsRef,
    showNoticeRef,
    setShowEmojiPicker,
    setRoomSearchQuery,
    setShowScrollDown,
    setShowRoomDrawer,
    setMessages,
    setMembers,
    setPeerTypingName,
    setCallState,
    setCallSignals,
  ]);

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
      try {
        inboxWsRef.current?.close();
      } catch {}
      try {
        chatWsRef.current?.close();
      } catch {}
    };
    (window as unknown as { __hgForceReconnectSockets?: () => void }).__hgForceReconnectSockets =
      forceReconnectSockets;
    document.addEventListener("visibilitychange", syncOnWake);
    window.addEventListener("online", forceReconnectSockets);
    return () => {
      delete (window as unknown as { __hgForceReconnectSockets?: () => void }).__hgForceReconnectSockets;
      document.removeEventListener("visibilitychange", syncOnWake);
      window.removeEventListener("online", forceReconnectSockets);
    };
  }, [hasActiveSession, requires2FA, activeChatId, loadChats, loadContacts, loadChatDetail, flushOfflineOutbox]);

  const broadcastRoom = useCallback(
    (payload: Record<string, unknown>) => {
      const pType = String(payload.type || "");
      const isMediaSig =
        pType === "webrtc_offer" ||
        pType === "webrtc_answer" ||
        pType === "webrtc_ice" ||
        pType === "webrtc_ready";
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
    },
    [activeChatId, callStateRef, chatsRef]
  );

  const openSafetyModal = useCallback(() => {
    setShowSafetyModal(true);
    setSafetyCode("Đang tính mã xác minh khóa...");
    computeChatSafetyFingerprint(activeChatId, me?.id || "")
      .then((code) => setSafetyCode(code))
      .catch((err) => setSafetyCode(err?.message || "Lỗi đồng bộ khóa — không thể tính mã xác minh"));
  }, [activeChatId, me?.id]);

  const trustChangedKeys = useCallback(() => {
    trustChangedKeysForChat(activeChatId)
      .then(() => {
        setRoomE2eeStatus(getRoomE2eeStatus(activeChatId));
        showNotice("Đã xác minh và cập nhật khóa thiết bị mới");
      })
      .catch(() => {});
  }, [activeChatId, showNotice]);

  return {
    roomE2eeStatus,
    setRoomE2eeStatus,
    showSafetyModal,
    setShowSafetyModal,
    safetyCode,
    skipAutoScrollRef,
    loadChatDetail,
    loadOlderMessages,
    flushOfflineOutbox,
    broadcastRoom,
    openSafetyModal,
    trustChangedKeys,
  };
}
