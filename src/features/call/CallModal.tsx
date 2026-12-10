import React, { useCallback, useEffect, useRef, useState } from "react";
import { startRingback, stopRingback, playEndCallTone, forceStopAllCallAudio } from "../../lib/callTones";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  PhoneIncoming,
  Wifi,
  MonitorUp,
  User,
  RefreshCw,
  Maximize2,
  Minimize2,
  Volume2,
  Volume1,
  Bluetooth,
} from "lucide-react";
import { apiFetch } from "../../lib/api";
import { getHgWasm, HgOpcode, HgWasmSession } from "../../lib/hgProto";
import { CallStatsMonitor, CallRouteType } from "../../lib/callTelemetry";

export interface CallSignalPacket {
  id: number;
  payload: Record<string, unknown>;
}

interface CallModalProps {
  callId?: string;
  chatId: string;
  chatTitle: string;
  video: boolean;
  isIncoming: boolean;
  autoAnswer?: boolean;
  initialOffer: RTCSessionDescriptionInit | null;
  signalQueue: CallSignalPacket[];
  onConsumeSignals: (upToId: number) => void;
  sendSignal: (data: Record<string, unknown>) => void;
  onClose: (reason?: string) => void;
}

function normalizeSdp(raw: unknown, fallbackType: "offer" | "answer"): RTCSessionDescriptionInit | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    return raw.trim() ? { type: fallbackType, sdp: raw } : null;
  }
  if (typeof raw === "object" && "sdp" in raw) {
    const obj = raw as { type?: RTCSdpType; sdp?: string };
    if (typeof obj.sdp === "string" && obj.sdp.trim()) {
      return { type: obj.type || fallbackType, sdp: obj.sdp };
    }
  }
  return null;
}

const sfuLog = (stage: string, detail?: Record<string, unknown>) => {
  const ts = new Date().toISOString().slice(11, 23);
  if (detail) {
    console.info(`[HG-SFU ${ts}] ${stage}`, detail);
  } else {
    console.info(`[HG-SFU ${ts}] ${stage}`);
  }
};

interface SfuParticipantItem {
  sessionId: string;
  userName: string;
  stream: MediaStream;
  updatedAt?: number;
}

const SfuVideoTile: React.FC<{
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

export const CallModal: React.FC<CallModalProps> = ({
  callId = "",
  chatId,
  chatTitle,
  video,
  isIncoming,
  autoAnswer = false,
  initialOffer,
  signalQueue,
  onConsumeSignals,
  sendSignal,
  onClose,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteMediaStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const localIcePoolRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingOfferRef = useRef<RTCSessionDescriptionInit | null>(normalizeSdp(initialOffer, "offer"));
  const remoteIceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const ringTimerRef = useRef<number | null>(null);
  const connectedRef = useRef(false);
  const connectedAtRef = useRef<number | null>(null);
  const startedRef = useRef(false);
  const closedRef = useRef(false);
  const ringApiTimersRef = useRef<number[]>([]);
  const fastDcRef = useRef<RTCDataChannel | null>(null);
  const p2pSessRef = useRef<HgWasmSession | null>(null);
  const iceRestartTimerRef = useRef<number | null>(null);
  const negotiatingRef = useRef(false);
  const processedOfferUfragRef = useRef<string>("");
  const lastAnswerSentAtRef = useRef<number>(0);
  const lastIceFlushAtRef = useRef<number>(0);
  const peerReadyRef = useRef(false);
  const lastOfferSentAtRef = useRef(0);
  const offerResendIvRef = useRef<number | null>(null);
  const calleeReadyIvRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release?: () => Promise<void> } | null>(null);
  const statsMonitorRef = useRef<CallStatsMonitor>(new CallStatsMonitor());
  const [routeInfo, setRouteInfo] = useState<{ type: CallRouteType; rttMs: number | null }>({
    type: "Đang dò",
    rttMs: null,
  });
  const sfuSessionIdRef = useRef<string>("");
  const sfuPcRef = useRef<RTCPeerConnection | null>(null);
  const sfuPublishedTracksRef = useRef<Array<{ trackName: string; kind: "audio" | "video" }>>([]);
  const sfuPulledKeysRef = useRef<Set<string>>(new Set());
  const [sfuParticipants, setSfuParticipants] = useState<Array<{ sessionId: string; userName: string; stream: MediaStream }>>([]);
  const sfuParticipantsCountRef = useRef<number>(0);
  sfuParticipantsCountRef.current = sfuParticipants.length;
  const [groupSfuMode, setGroupSfuMode] = useState<boolean>(false);
  const groupSfuModeRef = useRef<boolean>(false);
  const sfuNamesRef = useRef<Record<string, string>>({});
  const sfuMidToPeerRef = useRef<Record<string, { sessionId: string; userName: string }>>({});
  const sfuPullChainRef = useRef<Promise<void>>(Promise.resolve());
  const sfuPendingPeersRef = useRef<Array<{ sessionId: string; userName: string; tracks: Array<{ trackName: string; kind?: string }> }>>([]);
  useEffect(() => {
    const onWsReopen = () => {
      if (!closedRef.current && connectedRef.current && pcRef.current) {
        const st = pcRef.current.iceConnectionState;
        if (st !== "connected" && st !== "completed") {
          window.setTimeout(() => {
            (window as unknown as { __hgTriggerIceRestart?: () => void }).__hgTriggerIceRestart?.();
          }, 350);
        }
      }
    };
    window.addEventListener("hg-ws-open", onWsReopen);
    return () => window.removeEventListener("hg-ws-open", onWsReopen);
  }, []);

  const sendSignalRef = useRef(sendSignal);
  const onCloseRef = useRef(onClose);
  const onConsumeRef = useRef(onConsumeSignals);
  useEffect(() => {
    sendSignalRef.current = sendSignal;
    onCloseRef.current = onClose;
    onConsumeRef.current = onConsumeSignals;
  }, [sendSignal, onClose, onConsumeSignals]);

  const lastOfferPktRef = useRef<Record<string, unknown> | null>(null);
  const localIceHistoryRef = useRef<unknown[]>([]);
  const [ringing, setRinging] = useState(isIncoming && !autoAnswer);
  (window as unknown as { __hgCallAnswered?: boolean }).__hgCallAnswered = !(isIncoming && !autoAnswer);
  const [hasRemoteStream, setHasRemoteStream] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [status, setStatus] = useState<string>(
    !isIncoming ? "Đang đổ chuông..." : autoAnswer ? "Đang kết nối..." : "Cuộc gọi đến..."
  );
  const [reconnecting, setReconnecting] = useState(false);
  const [weakSignal, setWeakSignal] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(video);
  const [audioRoute, setAudioRoute] = useState<"earpiece" | "speaker" | "bluetooth">(video ? "speaker" : "earpiece");
  const [hasBluetooth, setHasBluetooth] = useState(false);
  const webSinkIdxRef = useRef(0);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [switchingCam, setSwitchingCam] = useState(false);
  const [fitMode, setFitMode] = useState<"contain" | "cover">("contain");
  const [isFullScreen, setIsFullScreen] = useState(true);
  const [isAndroidPip, setIsAndroidPip] = useState<boolean>(() =>
    Boolean((window as unknown as { __HG_IS_PIP__?: boolean }).__HG_IS_PIP__)
  );

  const stopRingtone = useCallback(() => {
    forceStopAllCallAudio();
    if (ringTimerRef.current !== null) {
      window.clearInterval(ringTimerRef.current);
      ringTimerRef.current = null;
    }
  }, []);

  const pullSfuPeerTracks = useCallback(
    (remoteSessionId: string, remoteTracks: Array<{ trackName: string; kind?: string }>, remoteUserName?: string) => {
      if (!remoteSessionId || remoteSessionId === sfuSessionIdRef.current) return;
      const peerLabel = remoteUserName || sfuNamesRef.current[remoteSessionId] || "Thành viên nhóm";
      sfuNamesRef.current[remoteSessionId] = peerLabel;

      const validTracks = (remoteTracks || []).filter((t) => {
        if (!t?.trackName) return false;
        const key = `${remoteSessionId}:${t.trackName}`;
        if (sfuPulledKeysRef.current.has(key)) return false;
        sfuPulledKeysRef.current.add(key);
        return true;
      });
      if (validTracks.length === 0) return;

      sfuPullChainRef.current = sfuPullChainRef.current
        .then(async () => {
          const mySessionId = sfuSessionIdRef.current;
          const sfuPc = sfuPcRef.current;
          if (!mySessionId || !sfuPc || closedRef.current) return;

          const beforeMids = new Set(
            sfuPc.getTransceivers().map((tr) => tr.mid).filter((m): m is string => Boolean(m))
          );

          sfuLog("pull-peer-start", { from: remoteSessionId.slice(0, 8), peer: peerLabel, tracks: validTracks.map((t) => t.trackName) });
          const pullRes = await apiFetch<{
            sessionDescription?: RTCSessionDescriptionInit;
            tracks?: Array<{ mid?: string; trackName?: string; sessionId?: string }>;
          }>("/api/calls/sfu/tracks", {
            method: "POST",
            body: JSON.stringify({
              session_id: mySessionId,
              tracks: validTracks.map((t) => ({
                location: "remote",
                sessionId: remoteSessionId,
                trackName: t.trackName,
              })),
            }),
          });

          if (Array.isArray(pullRes.tracks)) {
            for (const rt of pullRes.tracks) {
              if (rt?.mid) {
                const sid = String(rt.sessionId || remoteSessionId);
                sfuMidToPeerRef.current[String(rt.mid)] = {
                  sessionId: sid,
                  userName: sfuNamesRef.current[sid] || peerLabel,
                };
              }
            }
          }

          if (pullRes.sessionDescription?.sdp && !closedRef.current) {
            await sfuPc.setRemoteDescription(new RTCSessionDescription(pullRes.sessionDescription));
            for (const tr of sfuPc.getTransceivers()) {
              if (tr.mid && !beforeMids.has(tr.mid) && !sfuMidToPeerRef.current[tr.mid]) {
                sfuMidToPeerRef.current[tr.mid] = { sessionId: remoteSessionId, userName: peerLabel };
              }
            }
            const answer = await sfuPc.createAnswer();
            await sfuPc.setLocalDescription(answer);
            await apiFetch("/api/calls/sfu/renegotiate", {
              method: "PUT",
              body: JSON.stringify({
                session_id: mySessionId,
                session_description: { type: answer.type, sdp: answer.sdp },
              }),
            });
          }
        })
        .then(() => sfuLog("pull-peer-connected", { from: remoteSessionId.slice(0, 8), peer: peerLabel }))
        .catch((err) => sfuLog("pull-peer-error", { from: remoteSessionId.slice(0, 8), error: String(err) }));
    },
    []
  );

  const joinGroupCallViaSfu = useCallback(async (stream: MediaStream, iceServers: RTCIceServer[]) => {
    const sessRes = await apiFetch<{
      sessionId?: string;
      sessionDescription?: RTCSessionDescriptionInit;
    }>("/api/calls/sfu/session", {
      method: "POST",
      body: JSON.stringify({ chat_id: chatId }),
    });
    const sessionId = String(sessRes.sessionId || "").trim();
    if (!sessionId) throw new Error("Khong tao duoc phien SFU");
    sfuSessionIdRef.current = sessionId;
    sfuLog("session-created", { chatId, session: sessionId.slice(0, 8), localTracks: stream.getTracks().map((t) => t.kind) });
    groupSfuModeRef.current = true;
    setGroupSfuMode(true);

    const sfuPc = new RTCPeerConnection({
      iceServers,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    sfuPcRef.current = sfuPc;

    sfuPc.ontrack = (ev) => {
      const track = ev.track;
      const mid = ev.transceiver?.mid ? String(ev.transceiver.mid) : "";
      const mapped = mid ? sfuMidToPeerRef.current[mid] : undefined;
      const peerSessId = mapped?.sessionId || ev.streams?.[0]?.id || track.id;
      const peerName = mapped?.userName || sfuNamesRef.current[peerSessId] || "Thành viên nhóm";
      sfuLog("ontrack", { kind: track.kind, peer: peerName, session: peerSessId.slice(0, 8) });

      setHasRemoteStream(true);
      connectedRef.current = true;
      if (!connectedAtRef.current) connectedAtRef.current = Date.now();

      setSfuParticipants((prev) => {
        const idx = prev.findIndex((p) => p.sessionId === peerSessId);
        if (idx >= 0) {
          const oldTracks = prev[idx].stream.getTracks().filter((t) => t.id !== track.id && t.kind !== track.kind);
          const mergedStream = new MediaStream([...oldTracks, track]);
          const next = [...prev];
          next[idx] = { ...next[idx], userName: peerName, stream: mergedStream, updatedAt: Date.now() } as SfuParticipantItem;
          return next;
        }
        const initialStream = ev.streams?.[0] ? new MediaStream([...ev.streams[0].getTracks()]) : new MediaStream([track]);
        if (!initialStream.getTracks().some((t) => t.id === track.id)) {
          initialStream.addTrack(track);
        }
        return [...prev, { sessionId: peerSessId, userName: peerName, stream: initialStream, updatedAt: Date.now() } as SfuParticipantItem];
      });
    };

    const localTransceivers = stream.getTracks().map((track) => ({
      track,
      transceiver: sfuPc.addTransceiver(track, { direction: "sendonly" }),
    }));

    if (localTransceivers.length > 0) {
      const offer = await sfuPc.createOffer();
      await sfuPc.setLocalDescription(offer);

      const tracksToPush: Array<Record<string, unknown>> = localTransceivers.map(({ track, transceiver }, idx) => {
        const trackName = `${sessionId}-${track.kind}`;
        sfuPublishedTracksRef.current.push({ trackName, kind: track.kind as "audio" | "video" });
        return {
          location: "local",
          mid: transceiver.mid ?? String(idx),
          trackName,
        };
      });

      const pushRes = await apiFetch<{
        sessionDescription?: RTCSessionDescriptionInit;
      }>("/api/calls/sfu/tracks", {
        method: "POST",
        body: JSON.stringify({
          session_id: sessionId,
          session_description: { type: offer.type, sdp: offer.sdp },
          tracks: tracksToPush,
        }),
      });

      sfuLog("tracks-pushed", { session: sessionId.slice(0, 8), count: tracksToPush.length });
      if (pushRes.sessionDescription?.sdp) {
        await sfuPc.setRemoteDescription(new RTCSessionDescription(pushRes.sessionDescription));
      }
    }

    sendSignalRef.current({
      type: "sfu_joined",
      chat_id: chatId,
      call_id: callId,
      sfu_session_id: sessionId,
      tracks: sfuPublishedTracksRef.current,
    });
    sendSignalRef.current({
      type: "sfu_sync",
      chat_id: chatId,
      call_id: callId,
    });
    window.setTimeout(() => {
      if (!closedRef.current && sfuSessionIdRef.current) {
        sendSignalRef.current({
          type: "sfu_joined",
          chat_id: chatId,
          call_id: callId,
          sfu_session_id: sfuSessionIdRef.current,
          tracks: sfuPublishedTracksRef.current,
        });
        sendSignalRef.current({
          type: "sfu_sync",
          chat_id: chatId,
          call_id: callId,
        });
      }
    }, 1500);

    const queuedPeers = sfuPendingPeersRef.current.splice(0);
    for (const peer of queuedPeers) {
      pullSfuPeerTracks(peer.sessionId, peer.tracks, peer.userName);
    }

    stopRingback();
    stopRingtone();
    setRinging(false);
    setStatus("Đang gọi nhóm (SFU)");
  }, [callId, chatId, pullSfuPeerTracks, stopRingtone]);

  useEffect(() => {
    if (!groupSfuMode) return;
    const tracker = new Map<string, { packets: number; bytes: number; lastSeenAt: number }>();
    const iv = window.setInterval(async () => {
      const sfuPc = sfuPcRef.current;
      if (!sfuPc || closedRef.current) return;
      try {
        const stats = await sfuPc.getStats();
        const now = Date.now();
        const currentBySession = new Map<string, { packets: number; bytes: number }>();

        stats.forEach((r) => {
          if (r.type !== "inbound-rtp") return;
          const mid = typeof r.mid === "string" ? r.mid : "";
          const mapped = mid ? sfuMidToPeerRef.current[mid] : undefined;
          const sessId = mapped?.sessionId || "";
          if (!sessId) return;
          const prev = currentBySession.get(sessId) || { packets: 0, bytes: 0 };
          prev.packets += Number(r.packetsReceived || 0);
          prev.bytes += Number(r.bytesReceived || 0);
          currentBySession.set(sessId, prev);
        });

        const staleSessions: string[] = [];
        currentBySession.forEach((cur, sessId) => {
          const prev = tracker.get(sessId);
          if (!prev || cur.packets > prev.packets || cur.bytes > prev.bytes) {
            tracker.set(sessId, { packets: cur.packets, bytes: cur.bytes, lastSeenAt: now });
          } else if (now - prev.lastSeenAt >= 25000) {
            staleSessions.push(sessId);
            tracker.delete(sessId);
          }
        });

        if (staleSessions.length > 0) {
          const staleSet = new Set(staleSessions);
          for (const sessId of staleSessions) {
            sfuLog("peer-offline-removed", { session: sessId.slice(0, 8) });
            for (const key of Array.from(sfuPulledKeysRef.current)) {
              if (key.startsWith(`${sessId}:`)) sfuPulledKeysRef.current.delete(key);
            }
          }
          setSfuParticipants((prev) => {
            const next = prev.filter((p) => !staleSet.has(p.sessionId));
            if (prev.length > 0 && next.length === 0 && !closedRef.current) {
              window.setTimeout(() => {
                if (!closedRef.current && sfuParticipantsCountRef.current === 0) {
                  handleHangupRef.current();
                }
              }, 600);
            }
            return next;
          });
        }
      } catch {}
    }, 1000);
    return () => window.clearInterval(iv);
  }, [groupSfuMode]);

  const startIncomingRingtone = useCallback(() => {
    stopRingtone();
    if (closedRef.current) return;
    const isNativeAndroid = Boolean((window as unknown as { HgAndroid?: unknown }).HgAndroid);
    if (isNativeAndroid) return;
    const playTone = () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.16);
        gain.gain.setValueAtTime(0.09, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.46);
        window.setTimeout(() => ctx.close().catch(() => {}), 550);
      } catch {}
    };
    playTone();
    ringTimerRef.current = window.setInterval(playTone, 2100);
  }, [stopRingtone]);

  const stopOfferResend = useCallback(() => {
    if (offerResendIvRef.current !== null) {
      window.clearInterval(offerResendIvRef.current);
      offerResendIvRef.current = null;
    }
  }, []);

  const stopCalleeReadyPing = useCallback(() => {
    if (calleeReadyIvRef.current !== null) {
      window.clearInterval(calleeReadyIvRef.current);
      calleeReadyIvRef.current = null;
    }
  }, []);

  const attachRemoteMedia = useCallback((stream: MediaStream | null, forceVideoRebind = false) => {
    if (!stream) return;
    const vTracks = stream.getVideoTracks().filter((t) => t.readyState !== "ended");
    const aTracks = stream.getAudioTracks().filter((t) => t.readyState !== "ended");
    if (vTracks.length > 0 || aTracks.length > 0) {
      setHasRemoteStream(true);
    }

    const audEl = remoteAudioRef.current;
    if (audEl && aTracks.length > 0) {
      const curAud = audEl.srcObject as MediaStream | null;
      const curAudIds = curAud ? curAud.getAudioTracks().map((t) => t.id).join(",") : "";
      const nextAudIds = aTracks.map((t) => t.id).join(",");
      if (forceVideoRebind || curAudIds !== nextAudIds) {
        audEl.srcObject = new MediaStream(aTracks);
      }
      audEl.muted = false;
      audEl.volume = 1.0;
      audEl.play().catch(() => {});
      aTracks.forEach((track) => {
        track.onunmute = () => {
          setHasRemoteStream(true);
          const el = remoteAudioRef.current;
          if (!el) return;
          el.muted = false;
          el.volume = 1.0;
          el.play().catch(() => {});
        };
      });
    }

    const vidEl = remoteVideoRef.current;
    if (vidEl) {
      vidEl.muted = true;
      vidEl.playsInline = true;
      if (vTracks.length > 0) {
        const curVid = vidEl.srcObject as MediaStream | null;
        const curVidIds = curVid ? curVid.getVideoTracks().map((t) => t.id).join(",") : "";
        const nextVidIds = vTracks.map((t) => t.id).join(",");
        if (curVidIds !== nextVidIds || !curVid) {
          vidEl.srcObject = new MediaStream(vTracks);
        }
        if (vidEl.paused) {
          vidEl.play().catch(() => {});
        }
        vidEl.onloadeddata = () => {
          setHasRemoteStream(true);
          vidEl.play().catch(() => {});
        };
        vTracks.forEach((track) => {
          track.onunmute = () => {
            setHasRemoteStream(true);
            const el = remoteVideoRef.current;
            if (!el) return;
            el.srcObject = new MediaStream(vTracks);
            el.play().catch(() => {});
          };
        });
      }
    }
  }, []);

  const clearCallRingers = useCallback(() => {
    try {
      (window as unknown as {
        HgAndroid?: { dismissIncomingCall?: (chatId: string, callId: string) => void };
      }).HgAndroid?.dismissIncomingCall?.(chatId, callId || "");
    } catch {}
    stopOfferResend();
    stopCalleeReadyPing();
    for (const id of ringApiTimersRef.current) window.clearTimeout(id);
    ringApiTimersRef.current = [];
    if (iceRestartTimerRef.current !== null) {
      window.clearTimeout(iceRestartTimerRef.current);
      iceRestartTimerRef.current = null;
    }
    try {
      navigator.serviceWorker?.ready.then((reg) =>
        reg.getNotifications().then((list) => {
          for (const n of list) {
            if (n.tag && (n.tag.startsWith("hgchat-call") || n.tag.startsWith("hgcall-"))) n.close();
          }
        })
      );
    } catch {}
  }, [chatId, callId, stopOfferResend, stopCalleeReadyPing]);

  const sendWs = useCallback(
    (data: Record<string, unknown>) => {
      try {
        if (callId && !data.call_id) {
          data = { ...data, call_id: callId };
        }
        if (data.type === "webrtc_offer") {
          lastOfferPktRef.current = { ...data };
        } else if (data.type === "webrtc_ice" && data.candidate) {
          if (localIceHistoryRef.current.length < 40) {
            localIceHistoryRef.current.push(data.candidate);
          }
        }
        sendSignalRef.current({ chat_id: chatId, ...(callId ? { call_id: callId } : {}), ...data });
      } catch {}
    },
    [chatId, callId]
  );

  // Gửi lại toàn bộ ICE candidates (bao gồm host, srflx và relay/TURN) khi bên kia vừa sẵn sàng hoặc nhận Answer
  const flushAllLocalIce = useCallback(
    (force = false) => {
      if (closedRef.current) return;
      const nowTs = Date.now();
      if (!force && nowTs - lastIceFlushAtRef.current < 650) return;
      const rawPool =
        localIcePoolRef.current.length > 0
          ? localIcePoolRef.current
          : (localIceHistoryRef.current as RTCIceCandidateInit[]);
      if (rawPool.length === 0) return;
      lastIceFlushAtRef.current = nowTs;
      for (const cand of rawPool) {
        if (cand) {
          sendWs({ type: "webrtc_ice", candidate: cand });
        }
      }
    },
    [sendWs]
  );

  // Dong bo ForegroundService giu luong cuoc goi & che do bong bong PiP tren Android
  useEffect(() => {
    const bridge = (window as unknown as {
      HgAndroid?: {
        setCallForegroundState?: (
          active: boolean,
          video: boolean,
          chatId: string,
          callId: string,
          peerName: string,
          isGroup?: boolean
        ) => void;
      };
    }).HgAndroid;

    if (!ringing) {
      const isGroupCall =
        groupSfuMode ||
        groupSfuModeRef.current ||
        (typeof window !== "undefined" &&
          new URLSearchParams(window.location.search).get("g") === "1");
      try {
        bridge?.setCallForegroundState?.(true, video, chatId, callId || "", chatTitle, isGroupCall);
      } catch {}
    }

    const onPipChange = (ev: Event) => {
      const pip = Boolean((ev as CustomEvent<{ pip?: boolean }>).detail?.pip);
      setIsAndroidPip(pip);
      window.setTimeout(() => {
        remoteVideoRef.current?.play().catch(() => {});
        remoteAudioRef.current?.play().catch(() => {});
      }, 120);
    };

    window.addEventListener("hg-pip-mode", onPipChange);
    return () => {
      window.removeEventListener("hg-pip-mode", onPipChange);
    };
  }, [ringing, video, chatId, callId, chatTitle, groupSfuMode]);

  const cleanup = useCallback(() => {
    stopRingtone();
    clearCallRingers();
    fastDcRef.current?.close();
    fastDcRef.current = null;
    p2pSessRef.current?.close();
    p2pSessRef.current = null;
    (window as unknown as { __hgCallAnswered?: boolean }).__hgCallAnswered = false;
    try {
      (window as unknown as { HgAndroid?: { setCallAudioMode?: (active: boolean, video: boolean) => void } }).HgAndroid?.setCallAudioMode?.(false, false);
      (window as unknown as { HgAndroid?: { setCallForegroundState?: (a: boolean, v: boolean, c: string, id: string, n: string) => void } }).HgAndroid?.setCallForegroundState?.(false, false, chatId, callId || "", chatTitle);
    } catch {}
    remoteMediaStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    localIcePoolRef.current = [];
    localIceHistoryRef.current = [];
    remoteIceQueueRef.current = [];
    processedOfferUfragRef.current = "";
    statsMonitorRef.current.reset();
    setRouteInfo({ type: "Đang dò", rttMs: null });
    try { sfuPcRef.current?.close(); } catch {}
    sfuPcRef.current = null;
    sfuMidToPeerRef.current = {};
    sfuPulledKeysRef.current.clear();
    sfuPendingPeersRef.current = [];
    pcRef.current?.close();
    pcRef.current = null;
    try {
      wakeLockRef.current?.release?.().catch(() => {});
      wakeLockRef.current = null;
    } catch {}
  }, [stopRingtone, clearCallRingers, chatId, callId, chatTitle]);

  const endAndClose = useCallback(
    (reason?: string, notifyPeer = false, logCode: "CALL_ENDED" | "CALL_DECLINED" | "CALL_MISSED" | "CALL_BUSY" | "CALL_ERROR" = "CALL_ENDED") => {
      if (closedRef.current) return;
      closedRef.current = true;
      const durSec = connectedAtRef.current
        ? Math.max(1, Math.round((Date.now() - connectedAtRef.current) / 1000))
        : 0;
      const mm = String(Math.floor(durSec / 60)).padStart(2, "0");
      const ss = String(durSec % 60).padStart(2, "0");
      const fullReason =
        durSec > 0 && logCode === "CALL_ENDED"
          ? `${reason || "Cuộc gọi đã kết thúc"} (${mm}:${ss})`
          : reason || "Cuộc gọi đã kết thúc";

      playEndCallTone();
      if (notifyPeer) {
        if (groupSfuModeRef.current) {
          if (sfuSessionIdRef.current) {
            sendWs({ type: "sfu_left", is_group: "1", sfu_session_id: sfuSessionIdRef.current });
          }
          if (sfuParticipantsCountRef.current === 0) {
            sendWs({
              type: "webrtc_hangup",
              is_group: "1",
              reason: logCode.toLowerCase(),
              duration_sec: durSec,
              cancel_all: true,
            });
          }
        } else {
          sendWs({
            type: logCode === "CALL_DECLINED" ? "call_declined" : "webrtc_hangup",
            reason: logCode.toLowerCase(),
            duration_sec: durSec,
            cancel_all: !isIncoming && !connectedRef.current,
          });
        }
      }
      cleanup();
      onCloseRef.current(fullReason);
    },
    [cleanup, sendWs, isIncoming]
  );

  const sendP2pFast = (data: Record<string, unknown>) => {
    const dc = fastDcRef.current;
    const sess = p2pSessRef.current;
    if (dc && dc.readyState === "open" && sess?.ready) {
      const bin = sess.packJson(HgOpcode.EPHEMERAL, data);
      if (bin) dc.send(bin);
    }
  };

  const flushRemoteIce = async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription) return;
    while (remoteIceQueueRef.current.length > 0) {
      const cand = remoteIceQueueRef.current.shift();
      if (cand) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
    }
  };

  const attachRemoteOfferAndAnswer = useCallback(
    async (pc: RTCPeerConnection, offer: RTCSessionDescriptionInit) => {
      if (closedRef.current) return;
      const extractUfrag = (sdp?: string) => (sdp || "").match(/a=ice-ufrag:([^\r\n]+)/)?.[1]?.trim() || "";
      const curUfrag = extractUfrag(pc.remoteDescription?.sdp);
      const nextUfrag = extractUfrag(offer.sdp);

      // Chặn trùng lặp Offer đồng bộ theo ice-ufrag (tránh nhảy have-remote-offer nhiều lần)
      if (
        (nextUfrag && (processedOfferUfragRef.current === nextUfrag || curUfrag === nextUfrag)) ||
        (pc.remoteDescription && pc.remoteDescription.sdp === offer.sdp)
      ) {
        const nowTs = Date.now();
        if (pc.localDescription && nowTs - lastAnswerSentAtRef.current > 800) {
          lastAnswerSentAtRef.current = nowTs;
          sendWs({ type: "webrtc_answer", sdp: pc.localDescription });
        }
        return;
      }

      if (negotiatingRef.current) return;

      if (pc.signalingState === "have-local-offer") {
        try {
          await pc.setLocalDescription({ type: "rollback" });
        } catch {
          return;
        }
      } else if (pc.signalingState !== "stable") {
        return;
      }

      negotiatingRef.current = true;
      if (nextUfrag) {
        processedOfferUfragRef.current = nextUfrag;
      }
      try {
        setStatus("Đang kết nối...");
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await flushRemoteIce(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        lastAnswerSentAtRef.current = Date.now();
        sendWs({ type: "webrtc_answer", sdp: answer });
        // Báo Caller xả lại toàn bộ ICE candidates (bao gồm TURN) ngay khi Answer được tạo
        sendWs({ type: "webrtc_need_ice" });
      } catch {
        if (nextUfrag && processedOfferUfragRef.current === nextUfrag && !pc.remoteDescription) {
          processedOfferUfragRef.current = "";
        }
      } finally {
        negotiatingRef.current = false;
      }
    },
    [sendWs]
  );

  const startWebRTC = useCallback(async () => {
    if (startedRef.current || closedRef.current) return;
    startedRef.current = true;
    stopRingtone();
    if (closedRef.current) return;
    if (!isIncoming && !closedRef.current) {
      startRingback();
    }

    try {
      try {
        const ab = (window as unknown as {
          HgAndroid?: {
            setCallAudioMode?: (active: boolean, video: boolean) => void;
            hasBluetoothAudio?: () => boolean;
          };
        }).HgAndroid;
        ab?.setCallAudioMode?.(true, video);
        const btReady = Boolean(ab?.hasBluetoothAudio?.());
        setHasBluetooth(btReady);
        if (btReady) {
          setAudioRoute("bluetooth");
        } else {
          setAudioRoute(video ? "speaker" : "earpiece");
        }
      } catch {}

      const acquireMedia = async (): Promise<MediaStream> => {
        const tryGet = async (constraints: MediaStreamConstraints): Promise<MediaStream | null> => {
          try {
            if (!navigator.mediaDevices?.getUserMedia) return null;
            return await navigator.mediaDevices.getUserMedia(constraints);
          } catch {
            return null;
          }
        };

        if (video) {
          let stream = await tryGet({
            audio: true,
            video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
          });
          if (!stream) {
            await new Promise((r) => window.setTimeout(r, 320));
            stream = await tryGet({ audio: true, video: true });
          }
          if (stream) return stream;
        }

        let audioOnly = await tryGet({ audio: true, video: false });
        if (!audioOnly) {
          await new Promise((r) => window.setTimeout(r, 250));
          audioOnly = await tryGet({ audio: true, video: false });
        }
        if (audioOnly) {
          if (video) setCamOn(false);
          return audioOnly;
        }

        if (video) {
          const videoOnly = await tryGet({ audio: false, video: true });
          if (videoOnly) {
            setMicOn(false);
            return videoOnly;
          }
        }

        setMicOn(false);
        setCamOn(false);
        return new MediaStream();
      };

      const fetchIce = async (): Promise<RTCIceServer[]> => {
        let servers: RTCIceServer[] = [
          { urls: "stun:stun.cloudflare.com:3478" },
        ];
        try {
          const iceRes = await apiFetch<{
            rtc?: { iceServers?: RTCIceServer | RTCIceServer[] };
            iceServers?: RTCIceServer | RTCIceServer[];
          }>("/api/calls/ice-servers", { method: "POST" });
          const rawIce = iceRes?.rtc?.iceServers ?? iceRes?.iceServers;
          const seenStun = new Set<string>();
          const normalized: RTCIceServer[] = (Array.isArray(rawIce)
            ? rawIce
            : rawIce && typeof rawIce === "object" && "urls" in rawIce
            ? [rawIce]
            : []
          )
            .map((srv) => {
              const list = Array.isArray(srv.urls) ? srv.urls : [srv.urls];
              const stunUrls: string[] = [];
              const turnUrls: string[] = [];

              for (const u of list) {
                if (!u || u.includes("google.com") || u.endsWith(":53")) continue;
                if (u.startsWith("stun:")) {
                  // Chỉ giữ 1 STUN server để ưu tiên P2P srflx và tránh sinh trùng candidate
                  if (seenStun.size === 0) {
                    seenStun.add(u);
                    stunUrls.push(u);
                  }
                } else if (u.startsWith("turn:") || u.startsWith("turns:")) {
                  turnUrls.push(u);
                }
              }

              // Chỉ giữ 2 endpoint TURN cốt lõi: UDP 3478 (nhanh nhất cho 4G) và TLS 443 (vượt tường lửa)
              const preferredTurn = turnUrls.filter(
                (u) =>
                  (u.startsWith("turn:") && u.includes(":3478") && !u.includes("transport=tcp")) ||
                  (u.startsWith("turns:") && u.includes(":443"))
              );
              const finalTurn = preferredTurn.length > 0 ? preferredTurn : turnUrls.slice(0, 2);
              const cleaned = [...stunUrls, ...finalTurn];

              return { ...srv, urls: cleaned.length === 1 ? cleaned[0] : cleaned };
            })
            .filter((srv) => (Array.isArray(srv.urls) ? srv.urls.length > 0 : Boolean(srv.urls)));
          if (normalized.length > 0) {
            servers = normalized;
          }
        } catch {}
        return servers;
      };

      const [stream, iceServers, wasm] = await Promise.all([
        acquireMedia(),
        fetchIce(),
        getHgWasm().catch(() => null),
      ]);

      if (closedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      localStreamRef.current = stream;
      if (localVideoRef.current && stream.getVideoTracks().length > 0) {
        localVideoRef.current.srcObject = stream;
        void localVideoRef.current.play().catch(() => {});
      }

      const detectGroupChat = async (): Promise<boolean> => {
        try {
          if (new URLSearchParams(window.location.search).get("g") === "1") return true;
        } catch {}
        if (groupSfuModeRef.current || sfuPendingPeersRef.current.length > 0) return true;
        try {
          const memRes = await apiFetch<{ members?: unknown[]; data?: unknown[] } | unknown[]>(
            `/api/chats/${encodeURIComponent(chatId)}/members`
          );
          const list = Array.isArray(memRes)
            ? memRes
            : Array.isArray(memRes?.members)
            ? memRes.members
            : Array.isArray(memRes?.data)
            ? memRes.data
            : [];
          return list.length > 2;
        } catch {
          return false;
        }
      };

      if (await detectGroupChat()) {
        groupSfuModeRef.current = true;
        setGroupSfuMode(true);
        try {
          await joinGroupCallViaSfu(stream, iceServers);
          return;
        } catch (sfuErr) {
          console.warn("[HG-SFU] Fallback sang WebRTC truc tiep:", sfuErr);
          try { sfuPcRef.current?.close(); } catch {}
          sfuPcRef.current = null;
          sfuSessionIdRef.current = "";
          groupSfuModeRef.current = false;
          setGroupSfuMode(false);
        }
      }

      const pc = new RTCPeerConnection({
        iceServers,
        iceTransportPolicy: "all",
        iceCandidatePoolSize: 0,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });

      const performIceRestartLoop = (attempt = 0) => {
        if (closedRef.current || attempt > 6) return;
        if (iceRestartTimerRef.current) {
          window.clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        const curSt = pc.iceConnectionState;
        if (curSt === "connected" || curSt === "completed") {
          setReconnecting(false);
          setStatus("Đang trò chuyện");
          if (remoteMediaStreamRef.current) {
            attachRemoteMedia(remoteMediaStreamRef.current, true);
          }
          return;
        }
        setReconnecting(true);
        setStatus(connectedRef.current ? "Đang chuyển mạng, nối lại..." : "Đang thử kết nối lại...");
        (async () => {
          if (isIncoming) {
            sendWs({ type: "webrtc_ice_restart" });
            return;
          }
          if (!negotiatingRef.current) {
              if (pc.signalingState === "have-local-offer") {
                try { await pc.setLocalDescription({ type: "rollback" }); } catch {}
              }
              if (pc.signalingState !== "stable") return;
              localIcePoolRef.current = [];
              localIceHistoryRef.current = [];
            try {
              negotiatingRef.current = true;
              if (typeof pc.restartIce === "function") pc.restartIce();
              const offer = await pc.createOffer({ iceRestart: true });
              await pc.setLocalDescription(offer);
              localOfferRef.current = offer;
              sendWs({ type: "webrtc_offer", sdp: offer, video, restart: true });
            } catch {
            } finally {
              negotiatingRef.current = false;
            }
          }
        })();
        iceRestartTimerRef.current = window.setTimeout(() => {
          performIceRestartLoop(attempt + 1);
        }, 5000);
      };

      (window as unknown as { __hgJoinGroupSfu?: () => Promise<void> }).__hgJoinGroupSfu = async () => {
        if (!closedRef.current && localStreamRef.current) {
          await joinGroupCallViaSfu(localStreamRef.current, iceServers);
        }
      };
      (window as unknown as { __hgTriggerIceRestart?: () => void }).__hgTriggerIceRestart = () => {
        if (closedRef.current) return;
        performIceRestartLoop(0);
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          if (iceRestartTimerRef.current) {
            window.clearTimeout(iceRestartTimerRef.current);
            iceRestartTimerRef.current = null;
          }
          stopRingtone();
          clearCallRingers();
          if (!connectedRef.current) {
            connectedRef.current = true;
            connectedAtRef.current = Date.now();
            sendWs({ type: "webrtc_connected", started_at: connectedAtRef.current });
          }
          setReconnecting(false);
          setStatus("Đang trò chuyện");
          if (remoteMediaStreamRef.current) {
            attachRemoteMedia(remoteMediaStreamRef.current, true);
          }
        }
      };
      pc.oniceconnectionstatechange = () => {
        const st = pc.iceConnectionState;
        if (st === "checking") {
          setStatus(connectedRef.current ? "Đang kết nối lại mạng..." : "Đang kết nối...");
        } else if (st === "connected" || st === "completed") {
          if (iceRestartTimerRef.current) {
            window.clearTimeout(iceRestartTimerRef.current);
            iceRestartTimerRef.current = null;
          }
          stopRingtone();
          clearCallRingers();
          if (!connectedRef.current) {
            connectedRef.current = true;
            connectedAtRef.current = Date.now();
            sendWs({ type: "webrtc_connected", started_at: connectedAtRef.current });
          }
          setReconnecting(false);
          setStatus("Đang trò chuyện");
          if (remoteMediaStreamRef.current) {
            attachRemoteMedia(remoteMediaStreamRef.current, true);
          }
        } else if (st === "disconnected" || st === "failed") {
          if (iceRestartTimerRef.current) window.clearTimeout(iceRestartTimerRef.current);
          const delayMs = st === "failed" ? 1500 : 4500;
          iceRestartTimerRef.current = window.setTimeout(() => {
            if (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed") {
              performIceRestartLoop(0);
            }
          }, delayMs);
        } else if (st === "closed") {
          if (iceRestartTimerRef.current) window.clearTimeout(iceRestartTimerRef.current);
        }
      };
      if (wasm) {
        p2pSessRef.current = new HgWasmSession(wasm, !isIncoming);
      }
      const bindFastChannel = (dc: RTCDataChannel) => {
        dc.binaryType = "arraybuffer";
        fastDcRef.current = dc;
        dc.onopen = () => {
          if (!isIncoming && p2pSessRef.current) {
            dc.send(p2pSessRef.current.createHandshake());
          }
        };
        dc.onmessage = (ev) => {
          if (!(ev.data instanceof ArrayBuffer) || !p2pSessRef.current) return;
          const raw = new Uint8Array(ev.data);
          if (raw.length >= 4 && raw[3] === HgOpcode.HANDSHAKE) {
            if (p2pSessRef.current.acceptHandshake(raw) && isIncoming) {
              dc.send(p2pSessRef.current.createHandshake());
            }
            return;
          }
          p2pSessRef.current.unpackJson(raw);
        };
      };
      if (!isIncoming) {
        bindFastChannel(pc.createDataChannel("hg-fast", { ordered: false, maxRetransmits: 0 }));
      } else {
        pc.ondatachannel = (ev) => bindFastChannel(ev.channel);
      }

      if (closedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }
      stream.getTracks().forEach((track) => pc.addTrack(track, stream!));

      try {
        const caps = RTCRtpReceiver.getCapabilities?.("video");
        if (caps?.codecs?.length) {
          const preferred = [
            ...caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/vp8"),
            ...caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264"),
            ...caps.codecs.filter((c) => !["video/h264", "video/vp8"].includes(c.mimeType.toLowerCase())),
          ];
          pc.getTransceivers().forEach((tr) => {
            if (tr.receiver.track?.kind === "video" && typeof tr.setCodecPreferences === "function") {
              tr.setCodecPreferences(preferred);
            }
          });
        }
      } catch {}

      pc.ontrack = (ev) => {
        if (!remoteMediaStreamRef.current) {
          remoteMediaStreamRef.current = new MediaStream();
        }
        const targetStream = remoteMediaStreamRef.current;
        const incomingTracks = ev.streams[0] ? ev.streams[0].getTracks() : [ev.track];
        for (const tr of incomingTracks) {
          if (tr && !targetStream.getTracks().some((existing) => existing.id === tr.id)) {
            targetStream.addTrack(tr);
          }
        }
        stopRingtone();
        clearCallRingers();
        if (!connectedRef.current) {
          connectedRef.current = true;
          connectedAtRef.current = Date.now();
          sendWs({ type: "webrtc_connected", started_at: connectedAtRef.current });
        }
        attachRemoteMedia(targetStream, ev.track.kind === "video");
        setHasRemoteStream(true);
        setStatus("Đang trò chuyện");
      };

      // Lưu toàn bộ ICE candidates (host, srflx, relay) và gửi ngay lập tức (không trì hoãn TURN)
      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          const candJson = ev.candidate.toJSON();
          localIcePoolRef.current.push(candJson);
          localIceHistoryRef.current.push(candJson);
          sendWs({ type: "webrtc_ice", candidate: candJson });
        }
      };

      pcRef.current = pc;

      if (!isIncoming) {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        localOfferRef.current = offer;
        lastOfferSentAtRef.current = Date.now();
        sendWs({ type: "webrtc_offer", sdp: offer, video });
      } else {
        sendWs({ type: "webrtc_ready" });
        if (pendingOfferRef.current) {
          await attachRemoteOfferAndAnswer(pc, pendingOfferRef.current);
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const hasAnyTrack = Boolean(localStreamRef.current && localStreamRef.current.getTracks().length > 0);
      sfuLog("start-webrtc-error", { message: errMsg, groupSfu: groupSfuModeRef.current, hasAnyTrack });
      endAndClose(
        groupSfuModeRef.current
          ? `Lỗi phòng nhóm SFU: ${errMsg}`
          : hasAnyTrack
          ? `Lỗi kết nối cuộc gọi: ${errMsg}`
          : "Không truy cập được Camera/Micro trên thiết bị",
        !isIncoming,
        "CALL_ERROR"
      );
    }
  }, [attachRemoteMedia, attachRemoteOfferAndAnswer, chatId, clearCallRingers, endAndClose, isIncoming, joinGroupCallViaSfu, sendWs, stopRingtone, video]);

  useEffect(() => {
    if (ringing || !hasRemoteStream || !remoteMediaStreamRef.current) return;

    const bindAndPlayRemote = (forceRebind = false) => {
      const baseStream = remoteMediaStreamRef.current;
      if (!baseStream || closedRef.current) return;
      try {
        (window as unknown as { HgAndroid?: { setCallAudioMode?: (a: boolean, v: boolean) => void } })
          .HgAndroid?.setCallAudioMode?.(true, video);
      } catch {}

      attachRemoteMedia(baseStream, forceRebind);
    };

    bindAndPlayRemote(false);

    const onUnlockedOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      bindAndPlayRemote(true);
      window.setTimeout(() => {
        if (closedRef.current) return;
        bindAndPlayRemote(true);
        const vidEl = remoteVideoRef.current;
        if (video && vidEl && vidEl.videoWidth === 0) {
          sendWs({ type: "webrtc_ice_restart" });
        }
      }, 900);
    };

    const vidEl = remoteVideoRef.current;
    if (vidEl) {
      vidEl.onloadedmetadata = () => vidEl.play().catch(() => {});
    }

    document.addEventListener("visibilitychange", onUnlockedOrVisible);
    window.addEventListener("focus", onUnlockedOrVisible);
    window.addEventListener("hg-screen-unlocked", onUnlockedOrVisible);

    const healthCheck = window.setTimeout(() => {
      if (closedRef.current) return;
      const v = remoteVideoRef.current;
      if (video && v && v.videoWidth === 0 && document.visibilityState === "visible") {
        bindAndPlayRemote(true);
      }
    }, 3000);

    return () => {
      document.removeEventListener("visibilitychange", onUnlockedOrVisible);
      window.removeEventListener("focus", onUnlockedOrVisible);
      window.removeEventListener("hg-screen-unlocked", onUnlockedOrVisible);
      window.clearTimeout(healthCheck);
    };
  }, [ringing, hasRemoteStream, video, sendWs, attachRemoteMedia]);

  // Do loai ket noi (P2P / STUN / TURN / SFU) & tu dong giam bitrate video khi mang yeu
  useEffect(() => {
    const sampleNetwork = async () => {
      if (closedRef.current || !connectedRef.current) return;

      if (groupSfuModeRef.current && sfuPcRef.current) {
        const metrics = await statsMonitorRef.current.sample(sfuPcRef.current);
        setRouteInfo({ type: "SFU", rttMs: metrics.rttMs });
        setWeakSignal(metrics.quality === "poor");
        return;
      }

      const pc = pcRef.current;
      if (!pc) return;

      const metrics = await statsMonitorRef.current.sample(pc);
      setRouteInfo({ type: metrics.routeType, rttMs: metrics.rttMs });

      const isPoor =
        metrics.quality === "poor" ||
        (metrics.rttMs !== null && metrics.rttMs > 450) ||
        (metrics.packetLossPct !== null && metrics.packetLossPct > 8);
      setWeakSignal(isPoor);

      const videoSender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (videoSender) {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        const rtt = metrics.rttMs ?? 0;
        const targetRate = isPoor ? 240_000 : rtt > 220 ? 600_000 : 1_200_000;
        if (params.encodings[0].maxBitrate !== targetRate) {
          params.encodings[0].maxBitrate = targetRate;
          await videoSender.setParameters(params).catch(() => {});
        }
      }
    };

    const initialT = window.setTimeout(sampleNetwork, 600);
    const iv = window.setInterval(sampleNetwork, 2500);
    return () => {
      window.clearTimeout(initialT);
      window.clearInterval(iv);
    };
  }, [hasRemoteStream, status, groupSfuMode]);

  // Tu dong kich hoat lai am thanh/hinh anh neu vao cuoc goi muon (Late Join)
  useEffect(() => {
    if (ringing || hasRemoteStream) return;
    const t1 = window.setTimeout(() => {
      if (closedRef.current) return;
      remoteVideoRef.current?.play().catch(() => {});
      remoteAudioRef.current?.play().catch(() => {});
    }, 1800);
    return () => {
      window.clearTimeout(t1);
    };
  }, [ringing, hasRemoteStream]);

  // Watchdog giu luong video & am thanh khong bi dung/mat hinh khi chuyen tab hoac bam cham
  useEffect(() => {
    if (ringing) return;
    const iv = window.setInterval(() => {
      if (closedRef.current) return;
      const baseStream = remoteMediaStreamRef.current;
      if (baseStream) {
        const liveVideo = baseStream.getVideoTracks().filter((t) => t.readyState === "live");
        const liveAudio = baseStream.getAudioTracks().filter((t) => t.readyState === "live");
        if (liveVideo.length > 0 || liveAudio.length > 0) {
          setHasRemoteStream(true);
          attachRemoteMedia(baseStream, false);
        }
      }
      const localVid = localVideoRef.current;
      if (localVid && localStreamRef.current && !localVid.srcObject) {
        localVid.srcObject = localStreamRef.current;
        localVid.play().catch(() => {});
      } else if (localVid && localVid.paused && localStreamRef.current) {
        localVid.play().catch(() => {});
      }
    }, 2000);
    return () => window.clearInterval(iv);
  }, [ringing, attachRemoteMedia]);

  // Dem giay khi dang tro chuyen
  useEffect(() => {
    if (!hasRemoteStream && status !== "Đang trò chuyện") return;
    const t = window.setInterval(() => {
      if (connectedAtRef.current) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedAtRef.current) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [hasRemoteStream, status]);

  // Chieu goi di: phat lai Offer moi 2.5s cho den khi ben nhan phan hoi & het han sau 40s
  useEffect(() => {
    if (isIncoming) return;
    offerResendIvRef.current = window.setInterval(() => {
      const pc = pcRef.current;
      if (!closedRef.current && localOfferRef.current && pc && !pc.remoteDescription) {
        sendWs({ type: "webrtc_offer", sdp: localOfferRef.current, video });
      }
    }, 2500);

    const tTimeout = window.setTimeout(() => {
      if (!connectedRef.current && !closedRef.current) {
        endAndClose("Không bắt máy (Cuộc gọi nhỡ)", true, "CALL_MISSED");
      }
    }, 40000);

    ringApiTimersRef.current = [tTimeout];
    return () => {
      stopOfferResend();
      clearCallRingers();
    };
  }, [isIncoming, chatId, video, sendWs, endAndClose, stopOfferResend, clearCallRingers]);

  // Chieu nhan cuoc goi da bam Nghe may: xin Offer cho den khi nhan duoc SDP
  useEffect(() => {
    if (!isIncoming || ringing) return;
    let askedIceOnce = false;
    const pingReady = () => {
      if (closedRef.current) return;
      if (connectedRef.current && hasRemoteStream) {
        stopCalleeReadyPing();
        return;
      }
      const pc = pcRef.current;
      if (!pc || !pc.remoteDescription) {
        sendWs({ type: "webrtc_ready" });
      } else {
        if (!askedIceOnce) {
          askedIceOnce = true;
          sendWs({ type: "webrtc_need_ice" });
        }
        remoteVideoRef.current?.play().catch(() => {});
        remoteAudioRef.current?.play().catch(() => {});
        stopCalleeReadyPing();
      }
    };
    pingReady();
    calleeReadyIvRef.current = window.setInterval(pingReady, 1800);
    const waitTimeout = window.setTimeout(() => {
      if (!connectedRef.current && !closedRef.current) {
        endAndClose("Không thể thiết lập kết nối cuộc gọi", false, "CALL_ERROR");
      }
    }, 45000);
    return () => {
      stopCalleeReadyPing();
      window.clearTimeout(waitTimeout);
    };
  }, [isIncoming, ringing, hasRemoteStream, sendWs, endAndClose, stopCalleeReadyPing]);

  useEffect(() => {
    if (!isIncoming || !ringing || autoAnswer) return;
    const t = window.setTimeout(() => {
      if (!closedRef.current && ringing) {
        endAndClose("Cuộc gọi nhỡ", false, "CALL_MISSED");
      }
    }, 45000);
    return () => window.clearTimeout(t);
  }, [isIncoming, ringing, autoAnswer, endAndClose]);

  useEffect(() => {
    if (isIncoming && autoAnswer && ringing) {
      clearCallRingers();
      setRinging(false);
      setStatus("Đang kết nối...");
      startWebRTC();
    }
  }, [isIncoming, autoAnswer, ringing, clearCallRingers, startWebRTC]);

  useEffect(() => {
    const norm = normalizeSdp(initialOffer, "offer");
    if (norm && !pendingOfferRef.current) {
      pendingOfferRef.current = norm;
      if (pcRef.current && !ringing) {
        attachRemoteOfferAndAnswer(pcRef.current, norm).catch(() => {});
      }
    }
  }, [initialOffer, ringing, attachRemoteOfferAndAnswer]);

  useEffect(() => {
    const reqWake = async () => {
      try {
        const nav = navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release?: () => Promise<void> }> } };
        if (nav.wakeLock && !closedRef.current) {
          wakeLockRef.current = await nav.wakeLock.request("screen");
        }
      } catch {}
    };
    reqWake();
    const onVis = async () => {
      if (document.visibilityState !== "visible") return;
      reqWake();
      window.dispatchEvent(new Event("hg-resume-media"));
      remoteVideoRef.current?.play().catch(() => {});
      remoteAudioRef.current?.play().catch(() => {});
      const lv = localVideoRef.current;
      if (lv && localStreamRef.current) {
        if (lv.srcObject !== localStreamRef.current) lv.srcObject = localStreamRef.current;
        lv.play().catch(() => {});
      }
      if (!closedRef.current && video && camOn && localStreamRef.current) {
        const vTracks = localStreamRef.current.getVideoTracks();
        const hasLiveVid = vTracks.some((t) => t.readyState === "live");
        if (!hasLiveVid && navigator.mediaDevices?.getUserMedia) {
          try {
            const freshCam = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            const newTrack = freshCam.getVideoTracks()[0];
            if (newTrack && !closedRef.current) {
              vTracks.forEach((t) => t.stop());
              const nextStream = new MediaStream([...localStreamRef.current.getAudioTracks(), newTrack]);
              localStreamRef.current = nextStream;
              if (localVideoRef.current) {
                localVideoRef.current.srcObject = nextStream;
                localVideoRef.current.play().catch(() => {});
              }
              const activePc = sfuPcRef.current || pcRef.current;
              const vSender = activePc?.getSenders().find((s) => s.track?.kind === "video");
              if (vSender) await vSender.replaceTrack(newTrack).catch(() => {});
            }
          } catch {}
        }
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);

    if (!isIncoming || autoAnswer) {
      startWebRTC();
    } else {
      startIncomingRingtone();
    }
    const onUnload = () => {
      if (!closedRef.current) {
        if (groupSfuModeRef.current) {
          sendWs({ type: "sfu_left", chat_id: chatId, sfu_session_id: sfuSessionIdRef.current });
        } else {
          sendWs({ type: "webrtc_hangup", chat_id: chatId });
        }
      }
    };
    window.addEventListener("pagehide", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onVis);
      window.removeEventListener("pagehide", onUnload);
      cleanup();
    };
  }, []);

  useEffect(() => {
    if (signalQueue.length === 0) return;
    const maxId = signalQueue[signalQueue.length - 1].id;
    onConsumeRef.current(maxId);

    for (const pkt of signalQueue) {
      const sig = pkt.payload;
      const sigType = String(sig.type || "");
      const pc = pcRef.current;

      if (sigType === "webrtc_busy") {
        endAndClose("Người nhận đang bận", false, "CALL_BUSY");
        return;
      }
      if (sigType === "webrtc_ice_restart" && !isIncoming && pc && connectedRef.current && !negotiatingRef.current && (pc.signalingState === "stable" || pc.signalingState === "have-local-offer")) {
        (async () => {
          negotiatingRef.current = true;
          try {
            if (pc.signalingState === "have-local-offer") {
              try { await pc.setLocalDescription({ type: "rollback" }); } catch {}
            }
            localIcePoolRef.current = [];
            localIceHistoryRef.current = [];
            if (typeof pc.restartIce === "function") pc.restartIce();
            const offer = await pc.createOffer({ iceRestart: true });
            await pc.setLocalDescription(offer);
            localOfferRef.current = offer;
            sendWs({ type: "webrtc_offer", sdp: offer, video, restart: true });
          } catch {
          } finally {
            negotiatingRef.current = false;
          }
        })();
        continue;
      }
      if (sigType === "sfu_sync") {
        if (sfuSessionIdRef.current && !closedRef.current) {
          sendSignalRef.current({
            type: "sfu_joined",
            chat_id: chatId,
            call_id: callId,
            sfu_session_id: sfuSessionIdRef.current,
            tracks: sfuPublishedTracksRef.current,
          });
        }
        continue;
      }
      if (sigType === "sfu_joined") {
        const remoteSess = String(sig.sfu_session_id || "").trim();
        const remoteTracks = Array.isArray(sig.tracks)
          ? (sig.tracks as Array<{ trackName: string; kind?: string }>)
          : [];
        const remoteName = String(sig.display_name || sig.sender_name || "Thành viên nhóm");
        groupSfuModeRef.current = true;
        setGroupSfuMode(true);
        if (remoteSess && remoteSess !== sfuSessionIdRef.current) {
          sfuNamesRef.current[remoteSess] = remoteName;
          setSfuParticipants((prev) =>
            prev.some((p) => p.sessionId === remoteSess)
              ? prev.map((p) => (p.sessionId === remoteSess ? { ...p, userName: remoteName } : p))
              : [...prev, { sessionId: remoteSess, userName: remoteName, stream: new MediaStream() }]
          );
          if (sfuSessionIdRef.current) {
            pullSfuPeerTracks(remoteSess, remoteTracks, remoteName);
          } else {
            sfuPendingPeersRef.current.push({ sessionId: remoteSess, userName: remoteName, tracks: remoteTracks });
          }
        }
        continue;
      }
      if (sigType === "sfu_left") {
        const leftSess = String(sig.sfu_session_id || "").trim();
        if (leftSess) {
          sfuLog("peer-left", { session: leftSess.slice(0, 8) });
          for (const key of Array.from(sfuPulledKeysRef.current)) {
            if (key.startsWith(`${leftSess}:`)) sfuPulledKeysRef.current.delete(key);
          }
          setSfuParticipants((prev) => {
            const next = prev.filter((p) => p.sessionId !== leftSess);
            if (prev.length > 0 && next.length === 0 && !closedRef.current) {
              window.setTimeout(() => {
                if (!closedRef.current && sfuParticipantsCountRef.current === 0) {
                  handleHangupRef.current();
                }
              }, 600);
            }
            return next;
          });
        }
        continue;
      }
      if (sigType === "call_declined" || sig.reason === "declined") {
        if (groupSfuModeRef.current) continue;
        endAndClose("Người nhận đã từ chối cuộc gọi", false, "CALL_DECLINED");
        return;
      }
      if (sigType === "webrtc_hangup") {
        if (groupSfuModeRef.current) continue;
        const isMissedReason = sig.reason === "missed" || sig.reason === "call_missed";
        endAndClose(
          isMissedReason ? "Không bắt máy (Cuộc gọi nhỡ)" : "Cuộc gọi đã kết thúc",
          false,
          isMissedReason ? "CALL_MISSED" : "CALL_ENDED"
        );
        return;
      }

      if (sigType === "webrtc_ready") {
        if (!isIncoming && localOfferRef.current && pc && !pc.remoteDescription) {
          const nowTs = Date.now();
          const firstReady = !peerReadyRef.current;
          if (firstReady) {
            peerReadyRef.current = true;
            setStatus("Đang kết nối...");
          }
          if (firstReady || nowTs - lastOfferSentAtRef.current > 800) {
            lastOfferSentAtRef.current = nowTs;
            sendWs({ type: "webrtc_offer", sdp: localOfferRef.current, video });
            flushAllLocalIce(firstReady);
          }
        }
        continue;
      }

      if (sigType === "webrtc_offer" && sig.sdp) {
        stopCalleeReadyPing();
        const offer = normalizeSdp(sig.sdp, "offer");
        if (offer) {
          pendingOfferRef.current = offer;
          if (pc && !ringing) {
            attachRemoteOfferAndAnswer(pc, offer).catch(() => {});
          }
        }
        continue;
      }

      if (sigType === "webrtc_need_ice") {
        if (!isIncoming && localOfferRef.current) {
          const nowTs = Date.now();
          if (nowTs - lastOfferSentAtRef.current > 700) {
            lastOfferSentAtRef.current = nowTs;
            sendWs({ type: "webrtc_offer", sdp: localOfferRef.current, video });
          }
        } else if (isIncoming && pc?.localDescription) {
          sendWs({ type: "webrtc_answer", sdp: pc.localDescription });
        }
        flushAllLocalIce(false);
        if (connectedRef.current && connectedAtRef.current) {
          sendWs({ type: "webrtc_connected", started_at: connectedAtRef.current });
        }
        continue;
      }

      if (sigType === "webrtc_connected" && typeof sig.started_at === "number") {
        const peerStart = Math.min(Date.now(), Number(sig.started_at));
        if (!connectedAtRef.current || Math.abs(connectedAtRef.current - peerStart) > 1000) {
          connectedAtRef.current = peerStart;
          setElapsedSec(Math.max(0, Math.floor((Date.now() - peerStart) / 1000)));
        }
        continue;
      }

      if (sigType === "webrtc_answer" && sig.sdp && pc) {
        if (!isIncoming && connectedRef.current && connectedAtRef.current) {
          sendWs({ type: "webrtc_connected", started_at: connectedAtRef.current });
        }
        stopOfferResend();
        clearCallRingers();
        stopRingtone();
        const ans = normalizeSdp(sig.sdp, "answer");
        if (ans && !negotiatingRef.current && pc.signalingState === "have-local-offer") {
          negotiatingRef.current = true;
          setStatus("Đang kết nối...");
          pc.setRemoteDescription(new RTCSessionDescription(ans))
            .then(async () => {
              await flushRemoteIce(pc);
              // Callee vừa mới accept và tạo Answer -> xả toàn bộ ICE (kể cả TURN) ngay lập tức
              flushAllLocalIce(true);
            })
            .catch(() => {})
            .finally(() => {
              negotiatingRef.current = false;
            });
        } else if (!isIncoming && !connectedRef.current) {
          flushAllLocalIce(false);
        }
        continue;
      }

      if (sigType === "webrtc_ice" && sig.candidate) {
        const cand = sig.candidate as RTCIceCandidateInit;
        if (pc && pc.remoteDescription) {
          pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        } else {
          remoteIceQueueRef.current.push(cand);
        }
      }
    }
  }, [
    signalQueue,
    isIncoming,
    ringing,
    video,
    chatId,
    callId,
    attachRemoteOfferAndAnswer,
    clearCallRingers,
    endAndClose,
    flushAllLocalIce,
    pullSfuPeerTracks,
    sendWs,
    stopCalleeReadyPing,
    stopOfferResend,
    stopRingtone,
  ]);

  const handleAcceptCall = () => {
    clearCallRingers();
    setRinging(false);
    setStatus("Đang kết nối...");
    startWebRTC();
  };

  const handleHangupRef = useRef<() => void>(() => {});
  useEffect(() => {
    (window as unknown as { __hgHangupCall?: () => void }).__hgHangupCall = () => {
      handleHangupRef.current();
    };
    const onNetOnline = () => {
      if (!closedRef.current && connectedRef.current) {
        window.setTimeout(() => {
          (window as unknown as { __hgTriggerIceRestart?: () => void }).__hgTriggerIceRestart?.();
        }, 500);
      }
    };
    window.addEventListener("online", onNetOnline);
    return () => {
      window.removeEventListener("online", onNetOnline);
      delete (window as unknown as { __hgHangupCall?: () => void }).__hgHangupCall;
      delete (window as unknown as { __hgTriggerIceRestart?: () => void }).__hgTriggerIceRestart;
    };
  }, []);

  const handleHangup = () => {
    if (closedRef.current) return;
    const isDeclining = isIncoming && ringing;
    const isMissing = !isIncoming && !connectedRef.current;
    const durSec = connectedAtRef.current
      ? Math.max(1, Math.round((Date.now() - connectedAtRef.current) / 1000))
      : 0;
    const isGroupCall =
      groupSfuModeRef.current ||
      (typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("g") === "1");
    const shouldBroadcastGroupEnd = !isGroupCall || sfuParticipantsCountRef.current === 0;
    try {
      (window as unknown as {
        HgAndroid?: { notifyCallEnded?: (c: string, id: string, dur: number) => void };
      }).HgAndroid?.notifyCallEnded?.(chatId, callId || "", durSec);
    } catch {}
    if (shouldBroadcastGroupEnd || isDeclining) {
      apiFetch("/api/calls/ring", {
        method: "POST",
        body: JSON.stringify({
          chat_id: chatId,
          ...(callId ? { call_id: callId } : {}),
          video,
          missed: isMissing && shouldBroadcastGroupEnd,
          declined: isDeclining,
          ended: !isDeclining && !isMissing && shouldBroadcastGroupEnd,
          duration_sec: durSec,
        }),
      }).catch(() => {});
    }
    endAndClose(
      isDeclining ? "Đã từ chối cuộc gọi" : isMissing ? "Đã hủy cuộc gọi" : "Cuộc gọi đã kết thúc",
      true,
      isDeclining ? "CALL_DECLINED" : isMissing ? "CALL_MISSED" : "CALL_ENDED"
    );
  };

  handleHangupRef.current = handleHangup;

  const toggleMic = () => {
    const next = !micOn;
    localStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = next));
    setMicOn(next);
    sendP2pFast({ type: "media_state", mic: next });
  };

  const toggleCam = () => {
    const next = !camOn;
    localStreamRef.current?.getVideoTracks().forEach((t) => (t.enabled = next));
    setCamOn(next);
    sendP2pFast({ type: "media_state", cam: next });
  };

  const handleSwitchCamera = async () => {
    if (!video || switchingCam) return;
    setSwitchingCam(true);
    const nextMode: "user" | "environment" = facingMode === "user" ? "environment" : "user";
    try {
      const oldVideoTracks = localStreamRef.current?.getVideoTracks() || [];
      oldVideoTracks.forEach((t) => t.stop());

      const newCamStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: nextMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      }).catch(() =>
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: nextMode },
          audio: false,
        })
      );

      const newTrack = newCamStream.getVideoTracks()[0];
      if (newTrack) {
        newTrack.enabled = camOn;
        const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
        if (sender) {
          await sender.replaceTrack(newTrack);
        }
        const audioTracks = localStreamRef.current?.getAudioTracks() || [];
        const combined = new MediaStream([...audioTracks, newTrack]);
        localStreamRef.current = combined;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = combined;
          localVideoRef.current.play().catch(() => {});
        }
        setFacingMode(nextMode);
        sendP2pFast({ type: "camera_facing", facing: nextMode });
      }
    } catch {
      setStatus("Thiết bị chỉ có 1 camera");
      window.setTimeout(() => {
        if (connectedRef.current) setStatus("Đang trò chuyện");
      }, 2000);
    } finally {
      setSwitchingCam(false);
    }
  };

  const handleShareScreen = async () => {
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = displayStream.getVideoTracks()[0];
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
      if (sender && screenTrack) {
        await sender.replaceTrack(screenTrack);
        if (localVideoRef.current) localVideoRef.current.srcObject = displayStream;
      }
    } catch {}
  };

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");

  return (
    <div
      className={`fixed inset-0 z-[130] h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#090A0F] flex items-center justify-center animate-hg-fade ${
        isFullScreen ? "p-0" : "p-0 sm:p-5 bg-black/85 backdrop-blur-xl"
      }`}
    >
      <div
        className={`relative w-full flex flex-col overflow-hidden bg-[#090A0F] ${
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
                {connectedRef.current && (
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
                <span>{connectedRef.current ? `${status} • ${mm}:${ss}` : status}</span>
                {connectedRef.current && weakSignal && !reconnecting && (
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
                onClick={handleHangup}
                className="px-6 py-3.5 rounded-full bg-gradient-to-r from-rose-600 to-red-600 hover:brightness-110 text-white text-sm font-semibold flex items-center gap-2 shadow-[0_10px_28px_-6px_rgba(225,29,72,0.6),inset_0_1px_0_rgba(255,255,255,0.2)] transition hg-press"
              >
                <PhoneOff className="w-5 h-5" /> Từ chối
              </button>
              <button
                onClick={handleAcceptCall}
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
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 text-zinc-400 hg-chat-canvas">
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
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 text-zinc-400 hg-chat-canvas">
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
              <div className="pointer-events-auto inline-flex items-center gap-2 sm:gap-2.5 px-2.5 sm:px-3 py-2 rounded-full bg-[#121520]/82 backdrop-blur-2xl border border-white/[0.12] shadow-[0_20px_50px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.08)]">
                <button
                  onClick={toggleMic}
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
                      onClick={toggleCam}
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
                      onClick={handleSwitchCamera}
                      disabled={switchingCam}
                      title="Đổi camera trước / sau"
                      className="shrink-0 w-11 h-11 rounded-full bg-white/[0.08] border border-white/[0.08] text-white hover:bg-white/[0.15] flex items-center justify-center transition hg-press"
                    >
                      <RefreshCw className={`w-4 h-4 ${switchingCam ? "animate-spin" : ""}`} />
                    </button>

                    <button
                      onClick={handleShareScreen}
                      title="Chia sẻ màn hình"
                      className="hidden sm:flex w-11 h-11 rounded-full bg-white/[0.08] border border-white/[0.08] text-white hover:bg-white/[0.15] items-center justify-center transition hg-press"
                    >
                      <MonitorUp className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  onClick={handleHangup}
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
