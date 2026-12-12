import React, { useEffect, useState } from "react";
import { Copy, FileText, FolderOpen, Image as ImageIcon, Search, Users, X } from "lucide-react";
import { apiFetch } from "../lib/api";
import { formatTime } from "../lib/appHelpers";
import { matchesVietnameseQuery, searchLocalMessages } from "../lib/offlineDb";
import { MediaAttachment } from "./MediaAttachment";

type RoomDrawerTab = "media" | "files" | "search" | "members";

interface RoomDrawerProps {
  activeChat: {
    id: string;
    chat_type: string;
    retention_days: number;
    invite_code: string;
  };
  meId?: string;
  messages: Array<{
    id: string;
    sender_id: string;
    msg_type: React.ComponentProps<typeof MediaAttachment>["msgType"];
    content: string;
    media_key?: string | null;
    created_at: number;
  }>;
  members: Array<{
    user_id: string;
    display_name: string;
    username: string;
    role: string;
  }>;
  memberNameMap: Map<string, string>;
  roomDrawerTab: RoomDrawerTab;
  setRoomDrawerTab: (tab: RoomDrawerTab) => void;
  roomSearchQuery: string;
  setRoomSearchQuery: (q: string) => void;
  onClose: () => void;
  onReloadChats: () => void;
  onNotice: (text: string) => void;
}

export const RoomDrawer: React.FC<RoomDrawerProps> = ({
  activeChat,
  meId,
  messages,
  members,
  memberNameMap,
  roomDrawerTab,
  setRoomDrawerTab,
  roomSearchQuery,
  setRoomSearchQuery,
  onClose,
  onReloadChats,
  onNotice,
}) => {
  const [searchAllRooms, setSearchAllRooms] = useState(false);
  const [localHits, setLocalHits] = useState<
    Array<{ id: string; chat_id?: string; sender_id: string; msg_type: string; content: string; created_at: number }>
  >([]);
  const [searchingLocal, setSearchingLocal] = useState(false);

  useEffect(() => {
    if (roomDrawerTab !== "search") return;
    const q = roomSearchQuery.trim();
    if (!q) {
      setLocalHits([]);
      setSearchingLocal(false);
      return;
    }
    let cancelled = false;
    setSearchingLocal(true);
    const timer = window.setTimeout(() => {
      searchLocalMessages(q, searchAllRooms ? undefined : activeChat.id, 80)
        .then((rows) => {
          if (!cancelled) setLocalHits(rows);
        })
        .catch(() => {
          if (!cancelled) setLocalHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingLocal(false);
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [roomDrawerTab, roomSearchQuery, activeChat.id, searchAllRooms]);

  return (
    <aside className="fixed inset-0 z-30 md:static md:z-auto w-full md:w-80 lg:w-96 border-l hg-sidebar flex flex-col shrink-0 animate-hg-fade">
      <div className="px-4 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-2 hg-safe-top">
        <div className="flex items-center gap-2 min-w-0">
          <FolderOpen className="w-4 h-4 text-indigo-400 shrink-0" />
          <span className="font-bold text-sm hg-text-main truncate">Kho lưu trữ & Tìm kiếm</span>
        </div>
        <button
          type="button"
          onClick={onClose}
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
                placeholder="Tìm tin nhắn (hỗ trợ tiếng Việt không dấu)..."
                className="w-full pl-9 pr-3 py-2 rounded-xl hg-input text-xs"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSearchAllRooms(false)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                  !searchAllRooms ? "bg-indigo-500/25 text-indigo-200 border border-indigo-400/35" : "hg-btn-secondary hg-text-muted"
                }`}
              >
                Phòng này
              </button>
              <button
                type="button"
                onClick={() => setSearchAllRooms(true)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                  searchAllRooms ? "bg-indigo-500/25 text-indigo-200 border border-indigo-400/35" : "hg-btn-secondary hg-text-muted"
                }`}
              >
                Tất cả phòng (cục bộ)
              </button>
            </div>
            {(() => {
              const q = roomSearchQuery.trim();
              if (!q) {
                return (
                  <div className="text-center text-xs hg-text-muted py-8 leading-relaxed">
                    Gõ từ khóa (có dấu hoặc không dấu) để tìm ngoại tuyến trong bộ nhớ cục bộ đã giải mã.
                  </div>
                );
              }
              const mergedMap = new Map<
                string,
                { id: string; chat_id?: string; sender_id: string; msg_type: string; content: string; created_at: number }
              >();
              if (!searchAllRooms) {
                for (const m of messages) {
                  if ((m.msg_type === "text" || m.msg_type === "file") && matchesVietnameseQuery(m.content, q)) {
                    mergedMap.set(m.id, { ...m, chat_id: activeChat.id });
                  }
                }
              }
              for (const row of localHits) {
                if (!mergedMap.has(row.id)) mergedMap.set(row.id, row);
              }
              const hits = Array.from(mergedMap.values()).sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
              if (hits.length === 0) {
                return (
                  <div className="text-center text-xs hg-text-muted py-8">
                    {searchingLocal
                      ? "Đang tìm trong kho tin nhắn cục bộ..."
                      : `Không tìm thấy tin nhắn nào khớp với "${roomSearchQuery}".`}
                  </div>
                );
              }
              return (
                <>
                  <div className="text-[11px] hg-text-muted px-1">
                    Tìm thấy {hits.length} kết quả {searchAllRooms ? "trên toàn bộ máy" : "trong phòng này"}
                  </div>
                  {hits.map((h) => (
                    <div key={h.id} className="p-2.5 rounded-2xl hg-group-card space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-indigo-400">
                          {h.sender_id === meId ? "Bạn" : memberNameMap.get(h.sender_id) || "Thành viên"}
                        </span>
                        <span className="hg-text-muted">{formatTime(h.created_at)}</span>
                      </div>
                      <div className="text-xs hg-text-main break-words line-clamp-3">{h.content}</div>
                    </div>
                  ))}
                </>
              );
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
                    <span>{m.sender_id === meId ? "Bạn" : memberNameMap.get(m.sender_id) || "Thành viên"}</span>
                    <span>{formatTime(m.created_at)}</span>
                  </div>
                  <MediaAttachment
                    chatId={activeChat.id}
                    mediaKey={m.media_key || ""}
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
                    <span>{m.sender_id === meId ? "Bạn" : memberNameMap.get(m.sender_id) || "Thành viên"}</span>
                    <span>{formatTime(m.created_at)}</span>
                  </div>
                  <MediaAttachment
                    chatId={activeChat.id}
                    mediaKey={m.media_key || ""}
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
                    onReloadChats();
                    onNotice(`Đã đặt tự hủy sau ${days === 1 ? "24 giờ" : `${days} ngày`}`);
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
                    onNotice(`Đã sao chép mã mời: ${activeChat.invite_code}`);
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
                      {mem.display_name} {mem.user_id === meId ? "(Bạn)" : ""}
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
  );
};
