import React from "react";
import { MapPin, Mic, Paperclip, Send, Smile, Square, X } from "lucide-react";
import { formatMessagePreview } from "../lib/appHelpers";

const QUICK_EMOJIS = [
  "😀", "😂", "🥰", "😍", "🤣", "😊", "😎", "🥳",
  "😭", "😡", "🤔", "🙏", "👍", "👎", "❤️", "🔥",
  "🎉", "✨", "💯", "👌", "🤝", "👏", "💪", "🫶",
  "☕", "🍻", "🚀", "⚡", "✅", "❌", "📌", "💡",
];

export interface ChatComposerProps {
  me: { id: string; display_name: string } | null;
  draftText: string;
  setDraftText: React.Dispatch<React.SetStateAction<string>>;
  showEmojiPicker: boolean;
  setShowEmojiPicker: React.Dispatch<React.SetStateAction<boolean>>;
  uploading: boolean;
  uploadProgress: number | null;
  replyTo: any;
  editingMsg: any;
  onCancelReplyOrEdit: () => void;
  onSendMessage: (e: React.FormEvent) => void;
  fileInputRef: React.RefObject<HTMLInputElement>;
  onUploadFile: (file: File) => void;
  recording: boolean;
  onToggleRecordAudio: () => void;
  gpsEnabled: boolean;
  onShareLocation: () => void;
  broadcastRoom: (payload: Record<string, unknown>) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  me,
  draftText,
  setDraftText,
  showEmojiPicker,
  setShowEmojiPicker,
  uploading,
  uploadProgress,
  replyTo,
  editingMsg,
  onCancelReplyOrEdit,
  onSendMessage,
  fileInputRef,
  onUploadFile,
  recording,
  onToggleRecordAudio,
  gpsEnabled,
  onShareLocation,
  broadcastRoom,
}) => {
  return (
    <div className="px-3 sm:px-5 pt-1 pb-2.5 sm:pb-4 hg-safe-bottom z-10">
      <div className="max-w-4xl mx-auto space-y-2 relative">
        {showEmojiPicker && (
          <div className="p-2.5 rounded-2xl hg-modal-surface border shadow-2xl grid grid-cols-8 gap-1 w-72 max-w-full animate-hg-modal">
            {QUICK_EMOJIS.map((emo) => (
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
              onClick={onCancelReplyOrEdit}
              className="hg-text-muted hover:hg-text-main ml-2"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <form
          onSubmit={(e) => onSendMessage(e)}
          className="flex items-center gap-1.5 p-1.5 rounded-2xl hg-composer-capsule"
        >
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onUploadFile(f);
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
            onClick={onToggleRecordAudio}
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
              onClick={onShareLocation}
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
  );
};
