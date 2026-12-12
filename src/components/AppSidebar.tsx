import React from "react";
import {
  Bell,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";
import { KeepAlivePane } from "./KeepAlivePane";

type SidebarTab = "chats" | "groups" | "contacts";

interface AppSidebarProps {
  mobileMenuOpen: boolean;
  setMobileMenuOpen: (v: boolean) => void;
  me: { display_name: string; username: string } | null;
  onOpenSettings: () => void;
  onLogout: () => void;
  pushReady: boolean;
  showIosPwaHint: boolean;
  onEnablePermissions: () => void;
  sidebarTab: SidebarTab;
  setSidebarTab: (t: SidebarTab) => void;
  unreadDirectCount: number;
  unreadGroupCount: number;
  incomingReqs: Array<{ user_id: string; display_name: string; username: string }>;
  outgoingReqs: Array<{ user_id: string; display_name: string; username: string }>;
  chatFilter: string;
  setChatFilter: (v: string) => void;
  onOpenNewGroup: () => void;
  inviteCodeInput: string;
  setInviteCodeInput: (v: string) => void;
  onJoinByCode: (e: React.FormEvent) => void;
  filteredChats: Array<{
    id: string;
    title: string;
    chat_type: string;
    retention_days: number;
    peer_online?: boolean | number;
    unread_count?: number;
  }>;
  swipedChatId: string;
  setSwipedChatId: (id: string) => void;
  activeChatId: string | null;
  setActiveChatId: (id: string) => void;
  touchStartXRef: React.MutableRefObject<number>;
  longPressTimerRef: React.MutableRefObject<any>;
  onDeleteChat: (chatId: string) => void;
  userQuery: string;
  onSearchUsers: (q: string) => void;
  searchResults: Array<{ id: string; display_name: string; username: string }>;
  friendIds: Set<string>;
  incomingIds: Set<string>;
  outgoingIds: Set<string>;
  contacts: Array<{
    user_id: string;
    display_name: string;
    nickname?: string | null;
    username: string;
    online?: boolean | number;
  }>;
  onOpenDirectChat: (userId: string) => void;
  onAcceptFriend: (userId: string) => void;
  onSendFriendRequest: (userId: string) => void;
  onRemoveContact: (userId: string) => void;
}

export const AppSidebar: React.FC<AppSidebarProps> = ({
  mobileMenuOpen,
  setMobileMenuOpen,
  me,
  onOpenSettings,
  onLogout,
  pushReady,
  showIosPwaHint,
  onEnablePermissions,
  sidebarTab,
  setSidebarTab,
  unreadDirectCount,
  unreadGroupCount,
  incomingReqs,
  outgoingReqs,
  chatFilter,
  setChatFilter,
  onOpenNewGroup,
  inviteCodeInput,
  setInviteCodeInput,
  onJoinByCode,
  filteredChats,
  swipedChatId,
  setSwipedChatId,
  activeChatId,
  setActiveChatId,
  touchStartXRef,
  longPressTimerRef,
  onDeleteChat,
  userQuery,
  onSearchUsers,
  searchResults,
  friendIds,
  incomingIds,
  outgoingIds,
  contacts,
  onOpenDirectChat,
  onAcceptFriend,
  onSendFriendRequest,
  onRemoveContact,
}) => {
  return (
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
            onClick={onOpenSettings}
            title="Cài đặt"
            className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            onClick={onLogout}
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
          {showIosPwaHint ? (
            <p className="text-[11px] hg-text-sub leading-relaxed">
              Trên iPhone: bấm <strong>Chia sẻ</strong> → <strong>Thêm vào Màn hình chính</strong> rồi mở lại ứng dụng để bật thông báo.
            </p>
          ) : (
            <button
              onClick={onEnablePermissions}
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
                    onClick={onOpenNewGroup}
                    className="flex-1 py-1.5 px-2.5 rounded-xl hg-btn-secondary text-[11px] font-semibold text-indigo-300 flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Tạo Nhóm
                  </button>
                  <form onSubmit={onJoinByCode} className="flex gap-1 flex-1 hg-safe-bottom">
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
                        {Boolean(c.peer_online) && (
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
                      onClick={() => onDeleteChat(c.id)}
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
                onChange={(e) => onSearchUsers(e.target.value)}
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
                        onClick={() => onOpenDirectChat(u.id)}
                        className="px-3 py-1.5 rounded-xl hg-btn-primary text-[11px] font-semibold"
                      >
                        Nhắn tin
                      </button>
                    ) : incomingIds.has(u.id) ? (
                      <button
                        onClick={() => onAcceptFriend(u.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-semibold"
                      >
                        Chấp nhận
                      </button>
                    ) : outgoingIds.has(u.id) ? (
                      <span className="text-[11px] text-amber-400 font-medium">Đã gửi lời mời</span>
                    ) : (
                      <button
                        onClick={() => onSendFriendRequest(u.id)}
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
                        onClick={() => onAcceptFriend(r.user_id)}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1"
                      >
                        <UserCheck className="w-3.5 h-3.5" /> Đồng ý
                      </button>
                      <button
                        onClick={() => onRemoveContact(r.user_id)}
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
                      {Boolean(c.online) && <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />}
                    </div>
                    <div className="text-[11px] hg-text-muted font-mono truncate">{c.username}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => onOpenDirectChat(c.user_id)}
                      className="px-3 py-1.5 rounded-xl hg-btn-primary text-[11px] font-semibold"
                    >
                      Nhắn tin
                    </button>
                    <button
                      onClick={() => onRemoveContact(c.user_id)}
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
                      onClick={() => onRemoveContact(o.user_id)}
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
  );
};
