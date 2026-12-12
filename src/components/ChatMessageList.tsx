import React from "react";
import {
  ArrowDown,
  CheckCheck,
  Edit3,
  Lock,
  MapPin,
  PhoneCall,
  PhoneMissed,
  Pin,
  Reply,
  Trash2,
  Video,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { formatMessagePreview, formatTime, parseCallRecord } from "../lib/appHelpers";
import { MediaAttachment } from "./MediaAttachment";

export interface ChatMessageListProps {
  activeChat: { id: string; chat_type: string };
  meId?: string;
  messages: any[];
  setMessages: React.Dispatch<React.SetStateAction<any[]>>;
  memberNameMap: Map<string, string>;
  readersByMsgId: Map<string, string[]>;
  msgListRef: React.RefObject<HTMLDivElement>;
  msgEndRef: React.RefObject<HTMLDivElement>;
  hasMoreMsgs: boolean;
  loadingMoreMsgs: boolean;
  loadOlderMessages: () => void;
  showScrollDown: boolean;
  setShowScrollDown: (v: boolean) => void;
  selectedMsgId: string;
  setSelectedMsgId: React.Dispatch<React.SetStateAction<string>>;
  onStartCall: (video: boolean) => void;
  parseLocationPayload: (raw: string) => { lat: number; lng: number; label: string; coordsText: string } | null;
  broadcastRoom: (payload: Record<string, unknown>) => void;
  onReplyMessage: (msg: any) => void;
  onEditMessage: (msg: any) => void;
  onCacheMessage: (msg: any) => void;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  activeChat,
  meId,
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
  onStartCall,
  parseLocationPayload,
  broadcastRoom,
  onReplyMessage,
  onEditMessage,
  onCacheMessage,
}) => {
  return (
    <>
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
          const isMine = m.sender_id === meId;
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
                              onStartCall(info.video);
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
                  onClick={() => onReplyMessage(m)}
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
                    onClick={() => onEditMessage(m)}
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
                          onCacheMessage(nextMsg);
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
    </>
  );
};
