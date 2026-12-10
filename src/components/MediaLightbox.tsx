import React, { useEffect, useRef, useState } from "react";
import { X, ZoomIn, ZoomOut, Download, ChevronLeft, ChevronRight } from "lucide-react";

export interface MediaItem {
  url: string;
  kind: "image" | "video";
  name?: string;
}

interface MediaLightboxProps {
  items: MediaItem[];
  index: number;
  onClose: () => void;
  onChangeIndex: (next: number) => void;
}

export const MediaLightbox: React.FC<MediaLightboxProps> = ({
  items,
  index,
  onClose,
  onChangeIndex,
}) => {
  const [zoomed, setZoomed] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const current = items[index];

  useEffect(() => {
    setZoomed(false);
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && index > 0) onChangeIndex(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1) onChangeIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onClose, onChangeIndex]);

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-[9999] bg-black/92 backdrop-blur-xl flex flex-col select-none animate-hg-fade"
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null || zoomed) return;
        const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
        touchStartX.current = null;
        if (dx > 55 && index > 0) onChangeIndex(index - 1);
        if (dx < -55 && index < items.length - 1) onChangeIndex(index + 1);
      }}
    >
      <div className="hg-safe-top px-4 sm:px-6 py-3 flex items-center justify-between border-b border-white/[0.08] bg-black/50 backdrop-blur-xl z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          {items.length > 1 && (
            <span className="px-2.5 py-1 rounded-full bg-white/[0.08] border border-white/[0.1] text-xs font-semibold text-zinc-200">
              {index + 1} / {items.length}
            </span>
          )}
          <span className="text-xs text-zinc-400 font-medium truncate max-w-[45vw]">
            {current.name || "Xem phương tiện"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {current.kind === "image" && (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-xs font-medium text-zinc-100 flex items-center gap-1.5 transition hg-press"
            >
              {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{zoomed ? "Thu nhỏ 1x" : "Phóng to 2x"}</span>
            </button>
          )}
          <a
            href={current.url}
            download={current.name || "hgchat-media"}
            className="h-8 px-3.5 rounded-full hg-btn-primary text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Tải về</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/[0.08] hover:bg-rose-500/25 border border-white/[0.1] hover:border-rose-400/40 text-zinc-200 hover:text-rose-300 flex items-center justify-center transition hg-press"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        className="flex-1 relative flex items-center justify-center overflow-auto p-3 sm:p-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {index > 0 && (
          <button
            type="button"
            onClick={() => onChangeIndex(index - 1)}
            aria-label="Trước"
            className="fixed left-3 sm:left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.16] backdrop-blur-md border border-white/[0.12] text-white flex items-center justify-center shadow-xl transition hg-press"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {current.kind === "video" ? (
          <video
            key={current.url}
            src={current.url}
            controls
            autoPlay
            playsInline
            className="max-h-[82dvh] max-w-full rounded-2xl shadow-2xl border border-white/[0.1] bg-black"
          />
        ) : (
          <img
            src={current.url}
            alt={current.name || "media"}
            onClick={() => setZoomed((z) => !z)}
            className={`transition-transform duration-200 ease-out rounded-2xl shadow-2xl ${
              zoomed
                ? "scale-150 cursor-zoom-out"
                : "max-h-[82dvh] max-w-full object-contain cursor-zoom-in"
            }`}
          />
        )}

        {index < items.length - 1 && (
          <button
            type="button"
            onClick={() => onChangeIndex(index + 1)}
            aria-label="Tiếp theo"
            className="fixed right-3 sm:right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.16] backdrop-blur-md border border-white/[0.12] text-white flex items-center justify-center shadow-xl transition hg-press"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>
    </div>
  );
};
