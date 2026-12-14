import React from "react";
import {
  Bluetooth,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  User,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  Wifi,
} from "lucide-react";
import { CallRouteType } from "../../lib/callTelemetry";
import { SfuParticipantItem, SfuVideoTile } from "./SfuVideoTile";

export interface CallModalViewProps {
  chatTitle: string;
  video: boolean;
  ringing: boolean;
  status: string;
  mm: string;
  ss: string;
  isConnected: boolean;
  routeInfo: { type: CallRouteType | string; rttMs: number | null };
  groupSfuMode: boolean;
  sfuParticipants: SfuParticipantItem[];
  weakSignal: boolean;
  reconnecting: boolean;
  isAndroidPip: boolean;
  isFullScreen: boolean;
  setIsFullScreen: React.Dispatch<React.SetStateAction<boolean>>;
  fitMode: "contain" | "cover";
  setFitMode: React.Dispatch<React.SetStateAction<"contain" | "cover">>;
  hasRemoteStream: boolean;
  facingMode: string;
  micOn: boolean;
  camOn: boolean;
  switchingCam: boolean;
  audioRoute: "earpiece" | "speaker" | "bluetooth";
  setAudioRoute: React.Dispatch<React.SetStateAction<"earpiece" | "speaker" | "bluetooth">>;
  setHasBluetooth: React.Dispatch<React.SetStateAction<boolean>>;
  remoteAudioRef: React.RefObject<HTMLAudioElement>;
  remoteVideoRef: React.RefObject<HTMLVideoElement>;
  localVideoRef: React.RefObject<HTMLVideoElement>;
  webSinkIdxRef: React.MutableRefObject<number>;
  onAcceptCall: () => void;
  onHangup: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onSwitchCamera: () => void;
  onShareScreen: () => void;
}

export const CallModalView: React.FC<CallModalViewProps> = ({
  chatTitle,
  video,
  ringing,
  status,
  mm,
  ss,
  isConnected,
  routeInfo,
  groupSfuMode,
  sfuParticipants,
  weakSignal,
  reconnecting,
  isAndroidPip,
  isFullScreen,
  setIsFullScreen,
  fitMode,
  setFitMode,
  hasRemoteStream,
  facingMode,
  micOn,
  camOn,
  switchingCam,
  audioRoute,
  setAudioRoute,
  setHasBluetooth,
  remoteAudioRef,
  remoteVideoRef,
  localVideoRef,
  webSinkIdxRef,
  onAcceptCall,
  onHangup,
  onToggleMic,
  onToggleCam,
  onSwitchCamera,
  onShareScreen,
}) => {
  return (
    <div
      className={`fixed inset-0 z-[130] h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#090A0F] flex items-center justify-center animate-hg-fade ${
        isFullScreen ? "p-0" : "p-0 sm:p-5 bg-black/85 backdrop-blur-xl"
      }`}
    >
      <div
        className={`relative w-full flex flex-col overflow-hidden hg-call-surface ${
          isFullScreen
            ? "h-dvh rounded-none"
            : "h-dvh sm:h-[88dvh] sm:max-w-5xl sm:rounded-3xl sm:border sm:border-white/[0.1] sm:shadow-[0_28px_80px_-16px_rgba(0,0,0,0.92)]"
        }`}
      >
        {/* TOP FLOATING HEADER */}
        <div className="absolute top-0 inset-x-0 z-20 px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-5 bg-gradient-to-b from-[#090A0F]/95 via-[#090A0F]/60 to-transparent flex items-start justify-between gap-2 pointer-events-auto">
          <div className="min-w-0 flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500/25 to-blue-500/25 border border-indigo-400/35 flex items-center justify-center text-indigo-200 font-bold text-sm shrink-0 shadow-lg">
              {(chatTitle || "H").trim().charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="font-bold text-white text-base sm:text-lg truncate drop-shadow">
                  {chatTitle}
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-semibold text-emerald-300 shrink-0">
                  E2EE
                </span>
                {isConnected && (
                  <span
                    title={
                      routeInfo.type === "TURN"
                        ? "Đang truyền qua máy chủ trung chuyển TURN (tính vào hạn mức)"
                        : routeInfo.type === "STUN"
                        ? "Kết nối trực tiếp P2P qua Internet (STUN - 0 MB TURN)"
                        : routeInfo.type === "P2P"
                        ? "Kết nối trực tiếp mạng nội bộ LAN (0 MB TURN)"
                        : routeInfo.type === "SFU"
                        ? "Cuộc gọi nhóm qua Cloudflare SFU"
                        : "Đang kiểm tra tuyến kết nối"
                    }
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border backdrop-blur-md text-[10px] font-semibold shrink-0 ${
                      routeInfo.type === "TURN"
                        ? "bg-amber-500/15 border-amber-400/35 text-amber-300"
                        : routeInfo.type === "STUN"
                        ? "bg-cyan-500/15 border-cyan-400/35 text-cyan-300"
                        : routeInfo.type === "P2P"
                        ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                        : routeInfo.type === "SFU"
                        ? "bg-indigo-500/15 border-indigo-400/35 text-indigo-300"
                        : "bg-white/[0.08] border-white/[0.12] text-zinc-300"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        routeInfo.type === "TURN"
                          ? "bg-amber-400"
                          : routeInfo.type === "STUN"
                          ? "bg-cyan-400"
                          : routeInfo.type === "P2P"
                          ? "bg-emerald-400"
                          : routeInfo.type === "SFU"
                          ? "bg-indigo-400"
                          : "bg-zinc-400 animate-pulse"
                      }`}
                    />
                    <span>{routeInfo.type}</span>
                    {routeInfo.rttMs !== null && (
                      <span className="hidden sm:inline opacity-80">• {routeInfo.rttMs}ms</span>
                    )}
                  </span>
                )}
                {groupSfuMode && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-[10px] font-semibold text-indigo-200 shrink-0">
                    {sfuParticipants.length + 1} người
                  </span>
                )}
              </div>
              <div className="text-xs text-emerald-400 flex items-center gap-1.5 mt-0.5 font-medium flex-wrap">
                <Wifi className="w-3.5 h-3.5 shrink-0" />
                <span>{isConnected ? `${status} • ${mm}:${ss}` : status}</span>
                {isConnected && weakSignal && !reconnecting && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-200 text-[11px]">
                    Tín hiệu yếu
                  </span>
                )}
                {reconnecting && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-200 text-[11px] animate-pulse">
                    Đang kết nối lại mạng...
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className={`flex items-center gap-2 shrink-0 ${isAndroidPip ? "hidden" : ""}`}>
            {video && !ringing && (
              <button
                type="button"
                onClick={() => setFitMode((m) => (m === "contain" ? "cover" : "contain"))}
                title={fitMode === "contain" ? "Đang hiện toàn bộ khung hình" : "Đang phóng lấp đầy màn hình"}
                className="h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.12] text-[11px] font-semibold text-indigo-200 backdrop-blur-md shadow-lg transition hg-press"
              >
                {fitMode === "contain" ? "Toàn khung" : "Lấp đầy"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsFullScreen((f) => !f)}
              title={isFullScreen ? "Thu gọn cửa sổ" : "Mở toàn màn hình"}
              className="hidden sm:flex w-8 h-8 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.12] text-zinc-200 items-center justify-center backdrop-blur-md shadow-lg transition hg-press"
            >
              {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {ringing ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-7 hg-chat-canvas">
            <div className="relative flex items-center justify-center">
              <span className="absolute w-32 h-32 rounded-full bg-emerald-500/10 animate-ping" />
              <div className="relative w-24 h-24 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 flex items-center justify-center shadow-[0_0_40px_rgba(16,185,129,0.25)]">
                <PhoneIncoming className="w-10 h-10" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-extrabold hg-brand-gradient">{chatTitle}</div>
              <div className="text-xs text-zinc-400 mt-1.5">
                {video ? "Đang gọi Video cho bạn..." : "Đang gọi Thoại cho bạn..."}
              </div>
            </div>
            <div className="flex items-center gap-4 pt-2">
              <button
                onClick={onHangup}
                className="px-6 py-3.5 rounded-full bg-gradient-to-r from-rose-600 to-red-600 hover:brightness-110 text-white text-sm font-semibold flex items-center gap-2 shadow-[0_10px_28px_-6px_rgba(225,29,72,0.6),inset_0_1px_0_rgba(255,255,255,0.2)] transition hg-press"
              >
                <PhoneOff className="w-5 h-5" /> Từ chối
              </button>
              <button
                onClick={onAcceptCall}
                className="px-6 py-3.5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-600 hover:brightness-110 text-white text-sm font-semibold flex items-center gap-2 shadow-[0_10px_28px_-6px_rgba(16,185,129,0.6),inset_0_1px_0_rgba(255,255,255,0.2)] transition hg-press"
              >
                <PhoneIncoming className="w-5 h-5" /> Nghe máy
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* MAIN FULLSCREEN VIDEO STAGE */}
            <div className="relative flex-1 w-full h-full bg-black flex items-center justify-center overflow-hidden">
              <audio
                ref={remoteAudioRef}
                autoPlay
                playsInline
                style={{ position: "fixed", width: 1, height: 1, opacity: 0.01, pointerEvents: "none" }}
              />
              {groupSfuMode ? (
                sfuParticipants.length === 0 ? (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3.5 text-zinc-400 hg-chat-canvas">
                    <div className="relative flex items-center justify-center">
                      <span className="absolute w-28 h-28 rounded-full bg-indigo-500/10 animate-ping" />
                      <div className="relative w-20 h-20 rounded-full bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shadow-[0_0_36px_rgba(99,102,241,0.25)]">
                        <User className="w-9 h-9" />
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-zinc-200">{status}</span>
                    <span className="text-[11px] text-zinc-500">Đang chờ các thành viên trong nhóm tham gia...</span>
                  </div>
                ) : (
                  <div
                    className={`w-full h-full pt-20 pb-24 px-2.5 sm:px-4 overflow-y-auto grid gap-2.5 ${
                      sfuParticipants.length === 1
                        ? "grid-cols-1"
                        : sfuParticipants.length === 2
                        ? "grid-cols-1 sm:grid-cols-2"
                        : sfuParticipants.length <= 4
                        ? "grid-cols-2"
                        : sfuParticipants.length <= 9
                        ? "grid-cols-2 sm:grid-cols-3"
                        : "grid-cols-3 sm:grid-cols-4"
                    }`}
                  >
                    {sfuParticipants.map((p) => (
                      <SfuVideoTile key={p.sessionId} participant={p} fitMode={fitMode} />
                    ))}
                  </div>
                )
              ) : (
                <>
                  <video
                    ref={remoteVideoRef}
                    style={{ transform: "translateZ(0)" }}
                    autoPlay
                    playsInline
                    className={`w-full h-full ${
                      (isAndroidPip || fitMode === "cover") ? "object-cover" : "object-contain"
                    } opacity-100`}
                  />
                  {!hasRemoteStream && (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3.5 text-zinc-400 hg-chat-canvas">
                      <div className="relative flex items-center justify-center">
                        <span className="absolute w-28 h-28 rounded-full bg-indigo-500/10 animate-ping" />
                        <div className="relative w-20 h-20 rounded-full bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shadow-[0_0_36px_rgba(99,102,241,0.25)]">
                          <User className="w-9 h-9" />
                        </div>
                      </div>
                      <span className="text-xs font-medium text-zinc-300">{status}</span>
                    </div>
                  )}
                </>
              )}

              {/* DRAGGABLE LOCAL PIP BUBBLE */}
              <div
                onPointerDown={(e) => {
                  const el = e.currentTarget;
                  el.setPointerCapture(e.pointerId);
                  const rect = el.getBoundingClientRect();
                  el.dataset.dragging = "1";
                  el.dataset.startX = String(e.clientX - rect.left);
                  el.dataset.startY = String(e.clientY - rect.top);
                  el.style.transition = "none";
                  el.style.right = "auto";
                  el.style.bottom = "auto";
                  el.style.left = `${rect.left}px`;
                  el.style.top = `${rect.top}px`;
                }}
                onPointerMove={(e) => {
                  const el = e.currentTarget;
                  if (el.dataset.dragging !== "1") return;
                  const sx = Number(el.dataset.startX || 0);
                  const sy = Number(el.dataset.startY || 0);
                  const maxX = window.innerWidth - el.offsetWidth - 10;
                  const maxY = window.innerHeight - el.offsetHeight - 16;
                  const nx = Math.max(10, Math.min(maxX, e.clientX - sx));
                  const ny = Math.max(68, Math.min(maxY, e.clientY - sy));
                  el.style.left = `${nx}px`;
                  el.style.top = `${ny}px`;
                }}
                onPointerUp={(e) => {
                  const el = e.currentTarget;
                  if (el.dataset.dragging !== "1") return;
                  el.dataset.dragging = "0";
                  try { el.releasePointerCapture(e.pointerId); } catch {}
                  const rect = el.getBoundingClientRect();
                  const snapLeft = rect.left + rect.width / 2 < window.innerWidth / 2;
                  const snapTop = rect.top + rect.height / 2 < window.innerHeight / 2;
                  el.style.transition = "all 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
                  el.style.left = snapLeft ? "14px" : `${window.innerWidth - rect.width - 14}px`;
                  el.style.top = snapTop ? "78px" : `${window.innerHeight - rect.height - 106}px`;
                }}
                style={{ touchAction: "none" }}
                className={`w-28 h-40 sm:w-44 sm:h-32 rounded-2xl border border-white/25 shadow-[0_18px_44px_rgba(0,0,0,0.88)] absolute right-3.5 bottom-28 bg-[#0D0F16] z-20 overflow-hidden cursor-grab active:cursor-grabbing select-none ${
                  video && !isAndroidPip ? "block" : "hidden"
                }`}
              >
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`w-full h-full object-cover pointer-events-none ${
                    facingMode === "user" ? "scale-x-[-1]" : ""
                  }`}
                />
                <div className="absolute bottom-1.5 inset-x-1.5 flex items-center justify-between px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-md border border-white/10 text-[10px] text-zinc-200 pointer-events-none">
                  <span>Bạn</span>
                  <span className="text-indigo-300">⇄ Kéo</span>
                </div>
              </div>
            </div>

            {/* BOTTOM FLOATING GLASS CONTROL DOCK */}
            <div
              className={`absolute bottom-0 inset-x-0 z-20 px-3 sm:px-4 pt-3 pb-[max(1.15rem,env(safe-area-inset-bottom))] flex-nowrap items-center justify-center pointer-events-none ${
                isAndroidPip ? "hidden" : "flex"
              }`}
            >
              <div className="pointer-events-auto inline-flex items-center gap-2 sm:gap-2.5 px-2.5 sm:px-3 py-2 rounded-full hg-call-dock bg-[#121520]/82 backdrop-blur-2xl border border-white/[0.12] shadow-[0_20px_50px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.08)]">
                <button
                  onClick={onToggleMic}
                  title={micOn ? "Tắt Micro" : "Bật Micro"}
                  className={`shrink-0 w-11 h-11 rounded-full flex items-center justify-center border transition hg-press ${
                    micOn
                      ? "bg-white/[0.08] border-white/[0.08] text-white hover:bg-white/[0.15]"
                      : "bg-amber-500/20 text-amber-300 border-amber-400/35"
                  }`}
                >
                  {micOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
                </button>

                <button
                  onClick={async () => {
                    const ab = (window as unknown as {
                      HgAndroid?: {
                        hasBluetoothAudio?: () => boolean;
                        setAudioRoute?: (r: string) => void;
                        setSpeakerphoneOn?: (on: boolean) => void;
                      };
                    }).HgAndroid;
                    if (ab?.setAudioRoute || ab?.setSpeakerphoneOn) {
                      const btNow = Boolean(ab?.hasBluetoothAudio?.());
                      setHasBluetooth(btNow);
                      const order: Array<"earpiece" | "speaker" | "bluetooth"> = btNow
                        ? ["bluetooth", "speaker", "earpiece"]
                        : ["earpiece", "speaker"];
                      const curIdx = order.indexOf(audioRoute);
                      const nextRoute = order[(curIdx + 1) % order.length];
                      try {
                        if (ab.setAudioRoute) {
                          ab.setAudioRoute(nextRoute);
                        } else {
                          ab.setSpeakerphoneOn?.(nextRoute === "speaker");
                        }
                      } catch {}
                      setAudioRoute(nextRoute);
                      return;
                    }
                    const nextWeb = audioRoute === "speaker" ? "earpiece" : "speaker";
                    setAudioRoute(nextWeb);
                    try {
                      const devs = await navigator.mediaDevices?.enumerateDevices?.();
                      const outputs = (devs || []).filter((d) => d.kind === "audiooutput" && d.deviceId);
                      const audioEl = remoteAudioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
                      if (outputs.length > 1 && audioEl?.setSinkId) {
                        webSinkIdxRef.current = (webSinkIdxRef.current + 1) % outputs.length;
                        await audioEl.setSinkId(outputs[webSinkIdxRef.current].deviceId);
                      }
                    } catch {}
                  }}
                  title={
                    audioRoute === "bluetooth"
                      ? "Đang phát qua Bluetooth (Bấm để đổi loa)"
                      : audioRoute === "speaker"
                      ? "Đang bật Loa ngoài (Bấm để đổi)"
                      : "Đang dùng Loa trong (Bấm để đổi)"
                  }
                  className={`shrink-0 whitespace-nowrap h-11 px-3 sm:px-3.5 rounded-full border transition flex items-center justify-center gap-1.5 text-xs font-medium hg-press ${
                    audioRoute === "bluetooth"
                      ? "bg-indigo-500/20 text-indigo-300 border-indigo-400/35"
                      : audioRoute === "speaker"
                      ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/35"
                      : "bg-white/[0.08] border-white/[0.08] text-white hover:bg-white/[0.15]"
                  }`}
                >
                  {audioRoute === "bluetooth" ? (
                    <>
                      <Bluetooth className="w-4 h-4" />
                      <span className="hidden sm:inline">Bluetooth</span>
                    </>
                  ) : audioRoute === "speaker" ? (
                    <>
                      <Volume2 className="w-4 h-4" />
                      <span className="hidden sm:inline">Loa ngoài</span>
                    </>
                  ) : (
                    <>
                      <Volume1 className="w-4 h-4" />
                      <span className="hidden sm:inline">Loa trong</span>
                    </>
                  )}
                </button>

                {video && (
                  <>
                    <button
                      onClick={onToggleCam}
                      title={camOn ? "Tắt Camera" : "Bật Camera"}
                      className={`shrink-0 w-11 h-11 rounded-full flex items-center justify-center border transition hg-press ${
                        camOn
                          ? "bg-white/[0.08] border-white/[0.08] text-white hover:bg-white/[0.15]"
                          : "bg-amber-500/20 text-amber-300 border-amber-400/35"
                      }`}
                    >
                      {camOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
                    </button>

                    <button
                      onClick={onSwitchCamera}
                      disabled={switchingCam}
                      title="Đổi camera trước / sau"
                      className="shrink-0 w-11 h-11 rounded-full bg-white/[0.08] border border-white/[0.08] text-white hover:bg-white/[0.15] flex items-center justify-center transition hg-press"
                    >
                      <RefreshCw className={`w-4 h-4 ${switchingCam ? "animate-spin" : ""}`} />
                    </button>

                    <button
                      onClick={onShareScreen}
                      title="Chia sẻ màn hình"
                      className="hidden sm:flex w-11 h-11 rounded-full bg-white/[0.08] border border-white/[0.08] text-white hover:bg-white/[0.15] items-center justify-center transition hg-press"
                    >
                      <MonitorUp className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  onClick={onHangup}
                  className="shrink-0 whitespace-nowrap h-11 px-4 sm:px-5 rounded-full bg-gradient-to-r from-rose-600 to-red-600 hover:brightness-110 text-white text-sm font-semibold flex items-center justify-center gap-1.5 shadow-[0_8px_24px_-4px_rgba(225,29,72,0.6),inset_0_1px_0_rgba(255,255,255,0.2)] transition hg-press"
                >
                  <PhoneOff className="w-4 h-4 shrink-0" />
                  <span>Kết thúc</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
