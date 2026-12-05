import React, { useEffect, useState } from "react";
import { FileText, Download, Loader2, MapPin, ExternalLink } from "lucide-react";
import { getPrivateMediaUrl } from "../lib/media";

interface MediaAttachmentProps {
  mediaKey: string;
  msgType: string;
  fallbackName: string;
}

export const LocationAttachment: React.FC<{ content: string }> = ({ content }) => {
  let lat = 0;
  let lng = 0;
  let label = "Vị trí được chia sẻ";
  try {
    const parsed = JSON.parse(content);
    lat = Number(parsed.lat) || 0;
    lng = Number(parsed.lng) || 0;
    if (parsed.label) label = String(parsed.label);
  } catch {
    const m = content.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
    if (m) {
      lat = Number(m[1]);
      lng = Number(m[2]);
    }
  }

  const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;

  return (
    <a
      href={mapsUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-60 sm:w-64 rounded-xl bg-slate-950/75 border border-sky-400/30 p-3 hover:border-sky-300 transition space-y-2"
    >
      <div className="flex items-center gap-2.5">
        <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center shrink-0">
          <MapPin className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-white truncate">{label}</div>
          <div className="text-[11px] font-mono text-sky-300 truncate">
            {lat.toFixed(5)}, {lng.toFixed(5)}
          </div>
        </div>
      </div>
      <div className="pt-1.5 border-t border-white/10 flex items-center justify-between text-[11px] font-semibold text-emerald-300">
        <span>Xem trên bản đồ</span>
        <ExternalLink className="w-3.5 h-3.5" />
      </div>
    </a>
  );
};

export const MediaAttachment: React.FC<MediaAttachmentProps> = ({
  mediaKey,
  msgType,
  fallbackName,
}) => {
  const [url, setUrl] = useState<string>("");
  const [resolvedName, setResolvedName] = useState<string>(fallbackName);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let active = true;
    getPrivateMediaUrl(mediaKey)
      .then((res) => {
        if (!active) return;
        setUrl(res.url);
        if (res.fileName && !fallbackName) {
          setResolvedName(res.fileName);
        }
      })
      .catch(() => {
        if (active) setErr(true);
      });
    return () => {
      active = false;
    };
  }, [mediaKey, fallbackName]);

  const displayName = resolvedName || fallbackName;

  if (err) {
    return (
      <div className="text-xs italic opacity-75">
        Tệp đã hết hạn tự hủy hoặc không khả dụng ({displayName})
      </div>
    );
  }

  if (!url) {
    return (
      <div className="flex items-center gap-2 text-xs opacity-80 py-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Đang tải nội dung...
      </div>
    );
  }

  if (msgType === "image") {
    return (
      <a href={/^https?:\/\//i.test(url) ? url : "#"} target="_blank" rel="noopener noreferrer nofollow" className="block">
        <img
          src={url}
          alt={displayName}
          className="max-h-64 rounded-xl object-contain border border-white/10"
        />
      </a>
    );
  }

  if (msgType === "audio") {
    return <audio src={url} controls className="max-w-full h-9" />;
  }

  if (msgType === "video") {
    return (
      <video
        src={url}
        controls
        playsInline
        className="max-h-64 rounded-xl border border-white/10"
      />
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-black/25 hover:bg-black/40 transition"
    >
      <FileText className="w-4 h-4 shrink-0" />
      <span className="text-xs font-medium truncate max-w-[180px]">{displayName}</span>
      <Download className="w-3.5 h-3.5 shrink-0 opacity-75" />
    </a>
  );
};
