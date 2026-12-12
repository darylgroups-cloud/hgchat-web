import React from "react";
import { ShieldCheck, X } from "lucide-react";

interface SafetyModalProps {
  safetyCode: string;
  onClose: () => void;
  onNotice: (text: string) => void;
}

export const SafetyModal: React.FC<SafetyModalProps> = ({
  safetyCode,
  onClose,
  onNotice,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-hg-fade"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-3xl hg-modal-surface p-6 space-y-4 animate-hg-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-emerald-300 font-bold text-sm">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <span>Mã xác minh an toàn E2EE</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full hg-btn-secondary flex items-center justify-center"
            aria-label="Đóng"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <p className="text-xs hg-text-muted leading-relaxed">
          So sánh 60 chữ số này với thiết bị của đối phương (trong mục Thông tin phòng chat trên Android hoặc Web). Nếu trùng khớp hoàn toàn, cuộc trò chuyện được bảo vệ Zero-Knowledge E2EE.
        </p>
        <pre className="p-4 rounded-2xl hg-input text-center font-mono text-sm tracking-wider text-emerald-300 leading-7 select-all whitespace-pre-wrap">
          {safetyCode}
        </pre>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(safetyCode.replace(/\s+/g, " ").trim());
            onNotice("Đã sao chép mã xác minh an toàn");
          }}
          className="w-full py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 font-semibold text-xs hover:bg-emerald-500/25 transition hg-press"
        >
          Sao chép mã xác minh
        </button>
      </div>
    </div>
  );
};
