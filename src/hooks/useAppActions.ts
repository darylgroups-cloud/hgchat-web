import React from "react";
import { inspectTextForMaliciousLinks } from "../lib/securityGuard";
import { apiFetch } from "../lib/api";
import { uploadPrivateMedia } from "../lib/media";
import { E2EE_TEXT_PREFIX, E2EE_TEXT_PREFIX_V2, E2EE_TEXT_PREFIX_V3, encryptMessageForChat, getOrCreateRoomKey, getRoomE2eeStatus } from "../lib/e2ee";
import { enqueueOfflineMessage, clearCachedChatData, upsertCachedMessage } from "../lib/offlineDb";
import { ChatMessage, ChatRoomItem, UserProfile } from "../types/chat";

interface UseAppActionsParams {
  me: { id: string } | null;
  settings: { default_retention_days?: number } | null;
  activeChatId: string;
  activeChat: ChatRoomItem | null | undefined;
  members: Array<{ user_id: string }>;
  draftText: string;
  setDraftText: React.Dispatch<React.SetStateAction<string>>;
  editingMsg: ChatMessage | null;
  setEditingMsg: React.Dispatch<React.SetStateAction<ChatMessage | null>>;
  replyTo: ChatMessage | null;
  setReplyTo: React.Dispatch<React.SetStateAction<ChatMessage | null>>;
  groupType: "group" | "channel";
  groupTitle: string;
  setGroupTitle: (v: string) => void;
  selectedMemberIds: string[];
  setSelectedMemberIds: React.Dispatch<React.SetStateAction<string[]>>;
  inviteCodeInput: string;
  setInviteCodeInput: (v: string) => void;
  recording: boolean;
  setRecording: (v: boolean) => void;
  setUserQuery: (v: string) => void;
  setSearchResults: (v: UserProfile[]) => void;
  setChats: React.Dispatch<React.SetStateAction<ChatRoomItem[]>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setActiveChatId: (id: string) => void;
  setSidebarTab: (t: "chats" | "groups" | "contacts") => void;
  setMobileMenuOpen: (v: boolean) => void;
  setShowNewGroup: (v: boolean) => void;
  setSwipedChatId: (id: string) => void;
  setRoomE2eeStatus: (s: any) => void;
  setUploading: (v: boolean) => void;
  setUploadProgress: (v: number | null) => void;
  setCallState: React.Dispatch<React.SetStateAction<any>>;
  openedDirectChatRef: React.MutableRefObject<ChatRoomItem | null>;
  activeChatIdRef: React.MutableRefObject<string>;
  recorderRef: React.MutableRefObject<MediaRecorder | null>;
  audioChunksRef: React.MutableRefObject<Blob[]>;
  loadContacts: () => Promise<unknown>;
  loadChats: () => Promise<unknown>;
  showNotice: (text: string) => void;
  broadcastRoom: (payload: Record<string, unknown>) => void;
}

export function useAppActions(params: UseAppActionsParams) {
  const {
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
  } = params;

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

  return {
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
  };
}
