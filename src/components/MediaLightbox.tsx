import React, { useEffect, useRef, useState } from "react";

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
      className="fixed inset-0 z-[9999] bg-slate-950/95 backdrop-blur-md flex flex-col select-none"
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
      <div className="hg-safe-top px-4 py-3 flex items-center justify-between border-b border-slate-800/80 bg-slate-950/80">
        <div className="text-xs text-slate-300 font-medium truncate max-w-[50%]">
          {items.length > 1 ? `${index + 1} / ${items.length}` : current.name || "Xem phương tiện"}
        </div>
        <div className="flex items-center gap-2">
          {current.kind === "image" && (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-100"
            >
              {zoomed ? "Thu nhỏ 1x" : "Phóng to 2x"}
            </button>
          )}
          <a
            href={current.url}
            download={current.name || "hgchat-media"}
            className="px-3 py-1.5 rounded-lg bg-sky-600/20 border border-sky-500/40 text-xs text-sky-300"
          >
            Tải về
          </a>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-rose-600/20 border border-rose-500/40 text-rose-300 flex items-center justify-center font-bold"
            aria-label="Đóng"
          >
            ✕
          </button>
        </div>
      </div>

      <div
        className="flex-1 relative flex items-center justify-center overflow-auto p-3"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {index > 0 && (
          <button
            type="button"
            onClick={() => onChangeIndex(index - 1)}
            className="fixed left-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-slate-900/85 border border-slate-700 text-white flex items-center justify-center text-lg"
          >
            ‹
          </button>
        )}

        {current.kind === "video" ? (
          <video
            key={current.url}
            src={current.url}
            controls
            autoPlay
            playsInline
            className="max-h-[82dvh] max-w-full rounded-xl shadow-2xl bg-black"
          />
        ) : (
          <img
            src={current.url}
            alt={current.name || "media"}
            onClick={() => setZoomed((z) => !z)}
            className={`transition-transform duration-200 rounded-lg shadow-2xl ${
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
            className="fixed right-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-slate-900/85 border border-slate-700 text-white flex items-center justify-center text-lg"
          >
            ›
          </button>
        )}
      </div>
    </div>
  );
};
