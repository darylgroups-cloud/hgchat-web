import React from "react";
import {
  Copy,
  FolderOpen,
  Lock,
  LogOut,
  Menu,
  Phone,
  Pin,
  Search,
  ShieldAlert,
  ShieldCheck,
  Video,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { formatMessagePreview } from "../lib/appHelpers";

export interface ChatHeaderProps {
  activeChat: {
    id: string;
    title: string;
    chat_type: string;
    retention_days: number;
    invite_code: string;
    peer_online?: boolean | number;
    peer_user_id?: string | null;
  };
  roomE2eeStatus: string;
  peerTypingName: string;
  membersCount: number;
  showRoomDrawer: boolean;
  pinnedMsg?: any;
  onBackMobile: () => void;
  onOpenSafetyModal: () => void;
  onTrustChangedKeys: () => void;
  onNotice: (text: string) => void;
  onReloadChats: () => void;
  onReloadContacts: () => void;
  onStartCall: (video: boolean) => void;
  onOpenRoomSearch: () => void;
  onToggleRoomDrawer: () => void;
  onLeaveGroup: () => void;
  onUnpinMessage: (msgId: string) => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  activeChat,
  roomE2eeStatus,
  peerTypingName,
  membersCount,
  showRoomDrawer,
  pinnedMsg,
  onBackMobile,
  onOpenSafetyModal,
  onTrustChangedKeys,
  onNotice,
  onReloadChats,
  onReloadContacts,
  onStartCall,
  onOpenRoomSearch,
  onToggleRoomDrawer,
  onLeaveGroup,
  onUnpinMessage,
}) => {
  return (
    <>
      <header className="px-3.5 sm:px-5 py-3 border-b hg-glass-bar flex items-center justify-between gap-2 hg-safe-top z-10">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBackMobile}
            className="md:hidden w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>

          <div className="relative w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500/25 to-blue-500/25 border border-white/[0.1] flex items-center justify-center font-bold text-sm text-indigo-200 shrink-0">
            {(activeChat.title || "H").trim().charAt(0).toUpperCase()}
            {Boolean(activeChat.peer_online) && (
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#0D0F16] absolute bottom-0 right-0" />
            )}
          </div>

          <div className="min-w-0">
            <div className="font-bold text-sm sm:text-[15px] hg-text-main truncate flex items-center gap-2">
              <span className="truncate">{activeChat.title}</span>
              {roomE2eeStatus === "verified" && (
                <button
                  type="button"
                  onClick={onOpenSafetyModal}
                  title="Bấm để đối chiếu Mã xác minh an toàn E2EE"
                  className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-400/25 text-emerald-300 hover:bg-emerald-500/20 transition shrink-0 cursor-pointer hg-press"
                >
                  <ShieldCheck className="w-3 h-3" /> E2EE
                </button>
              )}
              {roomE2eeStatus === "key_changed" && (
                <button
                  type="button"
                  onClick={onTrustChangedKeys}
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
                    `${membersCount} thành viên`
                  )}
                </span>
              )}
              {activeChat.chat_type !== "direct" && (
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(activeChat.invite_code);
                    onNotice(`Đã sao chép mã mời: ${activeChat.invite_code}`);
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
              onReloadChats();
            }}
            className="hidden sm:block h-8 px-2.5 rounded-xl hg-btn-secondary text-[11px] font-medium cursor-pointer"
          >
            <option value={1}>Tự hủy 24h</option>
            <option value={7}>Tự hủy 7 ngày</option>
            <option value={29}>Tự hủy 29 ngày</option>
          </select>

          <button
            onClick={() => onStartCall(false)}
            title="Gọi thoại"
            className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-emerald-400 hover:bg-emerald-500/15 hover:border-emerald-400/30"
          >
            <Phone className="w-4 h-4" />
          </button>
          <button
            onClick={() => onStartCall(true)}
            title="Gọi Video"
            className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-sky-400 hover:bg-sky-500/15 hover:border-sky-400/30"
          >
            <Video className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onOpenRoomSearch}
            title="Tìm tin nhắn trong phòng"
            className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center hg-text-sub hover:text-indigo-400"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleRoomDrawer}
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
              type="button"
              onClick={async () => {
                const ok = window.confirm(
                  `Bạn có chắc muốn chặn "${activeChat.title}"? Hai bên sẽ không thể nhắn tin hoặc gọi nhau cho đến khi bạn bỏ chặn trong Cài đặt.`
                );
                if (!ok) return;
                try {
                  await apiFetch("/api/safety/block", {
                    method: "POST",
                    body: JSON.stringify({
                      target_user_id: activeChat.peer_user_id,
                      kind: "block",
                    }),
                  });
                  onNotice("Đã chặn người dùng này (có thể bỏ chặn trong Cài đặt → Bảo mật)");
                  onReloadContacts();
                  onReloadChats();
                } catch (err) {
                  onNotice(err instanceof Error ? err.message : "Không thể chặn người dùng này");
                }
              }}
              title="Chặn liên hệ"
              className="w-8 h-8 rounded-xl hg-btn-secondary flex items-center justify-center text-rose-400 hover:bg-rose-500/15 hover:border-rose-400/30"
            >
              <ShieldAlert className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={onLeaveGroup}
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
            onClick={() => onUnpinMessage(pinnedMsg.id)}
            className="text-[11px] hg-text-muted hover:hg-text-main ml-2 shrink-0"
          >
            Bỏ ghim
          </button>
        </div>
      )}
    </>
  );
};
