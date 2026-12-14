import React from "react";
import { X } from "lucide-react";

interface CreateGroupModalProps {
  groupType: "group" | "channel";
  setGroupType: (t: "group" | "channel") => void;
  groupTitle: string;
  setGroupTitle: (v: string) => void;
  contacts: Array<{
    user_id: string;
    display_name: string;
    username: string;
  }>;
  selectedMemberIds: string[];
  setSelectedMemberIds: React.Dispatch<React.SetStateAction<string[]>>;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const CreateGroupModal: React.FC<CreateGroupModalProps> = ({
  groupType,
  setGroupType,
  groupTitle,
  setGroupTitle,
  contacts,
  selectedMemberIds,
  setSelectedMemberIds,
  onSubmit,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-40 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-hg-fade"
      onClick={onClose}
    >
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-3xl hg-modal-surface overflow-hidden animate-hg-modal"
      >
        <div className="px-6 py-4 hg-carbon-header flex items-center justify-between">
          <h3 className="font-bold hg-text-main text-base">Tạo Nhóm hoặc Kênh mới</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hg-btn-secondary flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl hg-segmented text-xs">
            <button
              type="button"
              onClick={() => setGroupType("group")}
              className={`py-2 rounded-xl font-semibold transition hg-press ${
                groupType === "group" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main border border-transparent"
              }`}
            >
              Nhóm trò chuyện
            </button>
            <button
              type="button"
              onClick={() => setGroupType("channel")}
              className={`py-2 rounded-xl font-semibold transition hg-press ${
                groupType === "channel" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main border border-transparent"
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
            className="w-full h-10 px-3.5 rounded-xl hg-input text-sm"
          />
          <div className="max-h-44 overflow-y-auto space-y-2 rounded-2xl hg-group-card p-3.5">
            <div className="text-xs font-medium hg-text-muted">Thêm bạn bè vào nhóm</div>
            {contacts.length === 0 ? (
              <div className="text-xs hg-text-muted/80 py-1">Chưa có bạn bè nào trong danh bạ.</div>
            ) : (
              contacts.map((c) => (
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
                    className="rounded accent-slate-200"
                  />
                  <span>
                    {c.display_name} ({c.username})
                  </span>
                </label>
              ))
            )}
          </div>
          <button
            type="submit"
            className="w-full h-10 rounded-xl hg-btn-primary font-semibold text-sm"
          >
            Tạo ngay
          </button>
        </div>
      </form>
    </div>
  );
};
