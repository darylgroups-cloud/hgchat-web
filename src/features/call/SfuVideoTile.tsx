import React, { useEffect, useRef, useState } from "react";
import { VideoOff } from "lucide-react";

export interface SfuParticipantItem {
  sessionId: string;
  userName: string;
  stream: MediaStream;
  updatedAt?: number;
}

export const SfuVideoTile: React.FC<{
  participant: SfuParticipantItem;
  fitMode: "contain" | "cover";
}> = ({ participant, fitMode }) => {
  const vRef = useRef<HTMLVideoElement | null>(null);
  const aRef = useRef<HTMLAudioElement | null>(null);
  const [, setTrackTick] = useState(0);
  const hasVideo = participant.stream.getVideoTracks().some((t) => t.readyState === "live");

  useEffect(() => {
    const resumeTile = () => {
      if (vRef.current && vRef.current.srcObject !== participant.stream) {
        vRef.current.srcObject = participant.stream;
      }
      vRef.current?.play().catch(() => {});
      if (aRef.current && aRef.current.srcObject !== participant.stream) {
        aRef.current.srcObject = participant.stream;
      }
      aRef.current?.play().catch(() => {});
      setTrackTick((n) => n + 1);
    };
    resumeTile();
    for (const tr of participant.stream.getTracks()) {
      tr.onunmute = resumeTile;
      tr.onended = () => setTrackTick((n) => n + 1);
    }
    const onVis = () => {
      if (document.visibilityState === "visible") resumeTile();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", resumeTile);
    window.addEventListener("hg-resume-media", resumeTile);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", resumeTile);
      window.removeEventListener("hg-resume-media", resumeTile);
    };
  }, [participant.stream, participant.updatedAt, hasVideo]);

  const initial = (participant.userName || "T").trim().charAt(0).toUpperCase();

  return (
    <div className="relative w-full h-full min-h-[150px] rounded-2xl bg-[#121520] border border-white/[0.08] overflow-hidden flex items-center justify-center shadow-2xl">
      <audio ref={aRef} autoPlay playsInline className="hidden" />
      <video
        ref={vRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full ${fitMode === "cover" ? "object-cover" : "object-contain"} ${hasVideo ? "opacity-100" : "hidden"}`}
      />
      {!hasVideo && (
        <div className="flex flex-col items-center justify-center gap-2.5 p-3 text-center">
          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-gradient-to-br from-indigo-500/25 to-blue-500/25 border border-indigo-400/35 flex items-center justify-center text-indigo-200 font-extrabold text-xl shadow-lg">
            {initial}
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-[11px] text-zinc-400">
            <VideoOff className="w-3 h-3 text-amber-400" /> Chỉ thoại
          </span>
        </div>
      )}
      <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between pointer-events-none">
        <span className="px-2.5 py-1 rounded-full bg-black/60 border border-white/[0.1] backdrop-blur-md text-[11px] font-semibold text-white truncate max-w-[85%]">
          {participant.userName}
        </span>
      </div>
    </div>
  );
};
