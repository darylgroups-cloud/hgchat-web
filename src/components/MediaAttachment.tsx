import React, { useEffect, useState } from "react";
import { Download, FileText } from "lucide-react";
import { resolvePrivateMediaView } from "../lib/media";
import { E2EE_FILE_PREFIX, E2EE_FILE_PREFIX_V2 } from "../lib/e2ee";

export const MediaAttachment: React.FC<{
  chatId: string;
  mediaKey: string;
  msgType: string;
  fallbackName: string;
}> = ({ chatId, mediaKey, msgType, fallbackName }) => {
  const isEncrypted = fallbackName.startsWith(E2EE_FILE_PREFIX) || fallbackName.startsWith(E2EE_FILE_PREFIX_V2);
  const [url, setUrl] = useState("");
  const [fileName, setFileName] = useState(isEncrypted ? "Đang giải mã tệp..." : fallbackName);
  const [loading, setLoading] = useState(false);
  const [errText, setErrText] = useState("");

  useEffect(() => {
    if (!mediaKey) return;
    let active = true;
    setLoading(true);
    setErrText("");
    resolvePrivateMediaView(mediaKey, chatId, isEncrypted ? fallbackName : undefined)
      .then((res) => {
        if (!active) return;
        setUrl(res.url);
        if (res.fileName) setFileName(res.fileName);
      })
      .catch((err) => {
        if (!active) return;
        setErrText(err instanceof Error ? err.message : "Tệp đã hết hạn hoặc không giải mã được");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [chatId, mediaKey, fallbackName, isEncrypted]);

  if (!mediaKey) return null;
  if (loading) {
    return (
      <div className="text-xs hg-text-muted italic py-1">
        {isEncrypted ? "Đang tải & giải mã E2EE..." : "Đang tải tệp đính kèm..."}
      </div>
    );
  }
  if (!url) {
    return <div className="text-xs text-rose-400 italic py-1">{errText || "Tệp đã hết hạn hoặc bị xóa"}</div>;
  }

  if (msgType === "image") {
    return (
      <div className="mt-1 space-y-1.5">
        <a
          href={/^(https?:|blob:)/i.test(url) ? url : "#"}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="block"
        >
          <img
            src={url}
            alt={fileName}
            loading="lazy"
            className="max-h-72 max-w-full rounded-xl border border-white/15 object-contain shadow-md"
          />
        </a>
        <a
          href={url}
          download={fileName}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-[11px] text-white/90 hover:border-indigo-400/60 transition"
        >
          <Download className="w-3 h-3" />
          <span className="truncate max-w-[180px]">Tải ảnh gốc ({fileName})</span>
        </a>
      </div>
    );
  }

  if (msgType === "video") {
    return (
      <div className="mt-1 space-y-1.5">
        <video
          controls
          playsInline
          src={url}
          className="max-h-72 max-w-full rounded-xl border border-white/15 bg-black shadow-md"
        />
        <a
          href={url}
          download={fileName}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-[11px] text-white/90 hover:border-indigo-400/60 transition"
        >
          <Download className="w-3 h-3" />
          <span className="truncate max-w-[180px]">Tải video ({fileName})</span>
        </a>
      </div>
    );
  }

  if (msgType === "audio") {
    return (
      <audio controls src={url} className="mt-1 max-w-[240px] sm:max-w-[280px] h-9" />
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      download={fileName}
      className="mt-1 flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-black/35 backdrop-blur-md border border-white/15 text-xs text-white hover:border-indigo-400/60 transition"
    >
      <FileText className="w-4 h-4 shrink-0 text-indigo-300" />
      <span className="truncate max-w-[190px]">{fileName}</span>
      <Download className="w-3.5 h-3.5 ml-auto shrink-0 opacity-80" />
    </a>
  );
};
