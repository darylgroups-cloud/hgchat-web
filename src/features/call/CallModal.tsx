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
  const peerReadyRef = useRef(false);
  const lastOfferSentAtRef = useRef(0);
  const offerResendIvRef = useRef<number | null>(null);
  const calleeReadyIvRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release?: () => Promise<void> } | null>(null);
  const prevStatsRef = useRef<{ ts: number; bytes: number; lost: number; recv: number } | null>(null);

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
  const canNativePip = Boolean(
    (window as unknown as { HgAndroid?: { enterCallPip?: () => void } }).HgAndroid?.enterCallPip
  );

  const stopRingtone = useCallback(() => {
    forceStopAllCallAudio();
    if (ringTimerRef.current !== null) {
      window.clearInterval(ringTimerRef.current);
      ringTimerRef.current = null;
    }
  }, []);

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
        vTracks.forEach((track) => {
          track.onunmute = () => {
            setHasRemoteStream(true);
            const el = remoteVideoRef.current;
            if (!el) return;
            const existing = el.srcObject as MediaStream | null;
            const existingIds = existing ? existing.getVideoTracks().map((t) => t.id).join(",") : "";
            if (existingIds !== nextVidIds) {
              el.srcObject = new MediaStream(vTracks);
            }
            if (el.paused) el.play().catch(() => {});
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
  }, []);

  const sendWs = useCallback(
    (data: Record<string, unknown>) => {
      try {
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

  // Dong bo ForegroundService giu luong cuoc goi & che do bong bong PiP tren Android
  useEffect(() => {
    const bridge = (window as unknown as {
      HgAndroid?: {
        setCallForegroundState?: (
          active: boolean,
          video: boolean,
          chatId: string,
          callId: string,
          peerName: string
        ) => void;
      };
    }).HgAndroid;

    if (!ringing) {
      try {
        bridge?.setCallForegroundState?.(true, video, chatId, callId || "", chatTitle);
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
  }, [ringing, video, chatId, callId, chatTitle]);

  const cleanup = useCallback(() => {
    stopRingtone();
    clearCallRingers();
    fastDcRef.current?.close();
    fastDcRef.current = null;
    p2pSessRef.current?.close();
    p2pSessRef.current = null;
    try { (window as unknown as { HgAndroid?: { setCallAudioMode?: (active: boolean, video: boolean) => void } }).HgAndroid?.setCallAudioMode?.(false, false);
      (window as unknown as { HgAndroid?: { setCallForegroundState?: (a: boolean, v: boolean, c: string, id: string, n: string) => void } }).HgAndroid?.setCallForegroundState?.(false, false, chatId, callId || "", chatTitle); } catch {}
    remoteMediaStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    try {
      wakeLockRef.current?.release?.().catch(() => {});
      wakeLockRef.current = null;
    } catch {}
  }, [stopRingtone, clearCallRingers]);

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
        sendWs({
          type: logCode === "CALL_DECLINED" ? "call_declined" : "webrtc_hangup",
          reason: logCode.toLowerCase(),
          duration_sec: durSec,
        });
      }
      cleanup();
      onCloseRef.current(fullReason);
    },
    [cleanup, sendWs]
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
      if (negotiatingRef.current || closedRef.current) return;
      if (pc.remoteDescription && pc.remoteDescription.sdp === offer.sdp) {
        if (pc.localDescription) {
          sendWs({ type: "webrtc_answer", sdp: pc.localDescription });
        }
        return;
      }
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
      try {
        setStatus("Đang kết nối...");
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await flushRemoteIce(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({ type: "webrtc_answer", sdp: answer });
      } catch {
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
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: video ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false,
          });
        } catch {
          if (video) {
            try {
              return await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
            } catch {
              const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
              setCamOn(false);
              return audioOnly;
            }
          }
          throw new Error("NO_MEDIA");
        }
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
          const normalized: RTCIceServer[] = (Array.isArray(rawIce)
            ? rawIce
            : rawIce && typeof rawIce === "object" && "urls" in rawIce
            ? [rawIce]
            : []
          ).filter((srv) => !JSON.stringify(srv.urls || "").includes("google.com"));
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

      const pc = new RTCPeerConnection({
        iceServers,
        iceTransportPolicy: "all",
        iceCandidatePoolSize: 10,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });

      const performIceRestartLoop = (attempt = 0) => {
        if (closedRef.current || attempt > 14) return;
        if (iceRestartTimerRef.current) {
          window.clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        const curSt = pc.iceConnectionState;
        if (attempt > 0 && (curSt === "connected" || curSt === "completed")) {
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
          if (!negotiatingRef.current && pc.signalingState === "stable") {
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
        }, 2400);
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
          const delayMs = st === "failed" ? 350 : 1100;
          iceRestartTimerRef.current = window.setTimeout(() => {
            performIceRestartLoop(0);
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
    } catch {
      endAndClose("Không truy cập được Camera/Micro trên thiết bị", true, "CALL_ERROR");
    }
  }, [attachRemoteOfferAndAnswer, clearCallRingers, endAndClose, isIncoming, sendWs, stopRingtone, video]);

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
        sendWs({ type: "webrtc_ice_restart" });
      }
    }, 2500);

    return () => {
      document.removeEventListener("visibilitychange", onUnlockedOrVisible);
      window.removeEventListener("focus", onUnlockedOrVisible);
      window.removeEventListener("hg-screen-unlocked", onUnlockedOrVisible);
      window.clearTimeout(healthCheck);
    };
  }, [ringing, hasRemoteStream, video, sendWs]);

  // Tu dong giam bitrate video khi mang yeu de uu tien giu tieng ro
  useEffect(() => {
    const iv = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || closedRef.current || !connectedRef.current) return;
      try {
        const stats = await pc.getStats();
        let rttMs = 0;
        let lost = 0;
        let recv = 0;
        stats.forEach((r) => {
          if (r.type === "candidate-pair" && r.state === "succeeded" && typeof r.currentRoundTripTime === "number") {
            rttMs = Math.round(r.currentRoundTripTime * 1000);
          }
          if (r.type === "inbound-rtp") {
            lost += Number(r.packetsLost || 0);
            recv += Number(r.packetsReceived || 0);
          }
        });
        let lossPct = 0;
        if (prevStatsRef.current) {
          const dLost = Math.max(0, lost - prevStatsRef.current.lost);
          const dRecv = Math.max(0, recv - prevStatsRef.current.recv);
          if (dLost + dRecv > 0) lossPct = (dLost / (dLost + dRecv)) * 100;
        }
        prevStatsRef.current = { ts: Date.now(), bytes: 0, lost, recv };
        const isPoor = rttMs > 450 || lossPct > 8;
        setWeakSignal(isPoor);
        const videoSender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (videoSender) {
          const params = videoSender.getParameters();
          if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
          const targetRate = isPoor ? 240_000 : rttMs > 220 ? 600_000 : 1_200_000;
          if (params.encodings[0].maxBitrate !== targetRate) {
            params.encodings[0].maxBitrate = targetRate;
            await videoSender.setParameters(params).catch(() => {});
          }
        }
      } catch {}
    }, 3000);
    return () => window.clearInterval(iv);
  }, []);

  // Tu dong kich hoat lai am thanh/hinh anh neu vao cuoc goi muon (Late Join)
  useEffect(() => {
    if (ringing || hasRemoteStream) return;
    const recoverMedia = () => {
      if (closedRef.current) return;
      try {
        (window as unknown as { HgAndroid?: { setCallAudioMode?: (a: boolean, v: boolean) => void } })
          .HgAndroid?.setCallAudioMode?.(true, video);
      } catch {}
      remoteVideoRef.current?.play().catch(() => {});
      remoteAudioRef.current?.play().catch(() => {});
      const pc = pcRef.current;
      if (pc && !pc.remoteDescription) {
        sendWs({ type: "webrtc_ready" });
      }
    };
    const t1 = window.setTimeout(() => {
      if (closedRef.current) return;
      remoteVideoRef.current?.play().catch(() => {});
      remoteAudioRef.current?.play().catch(() => {});
    }, 1800);
    return () => {
      window.clearTimeout(t1);
    };
  }, [ringing, hasRemoteStream, video, sendWs]);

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
      if (!closedRef.current && localOfferRef.current && pc && !pc.remoteDescription && !peerReadyRef.current) {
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
    const onVis = () => {
      if (document.visibilityState === "visible") reqWake();
    };
    document.addEventListener("visibilitychange", onVis);

    if (!isIncoming || autoAnswer) {
      startWebRTC();
    } else {
      startIncomingRingtone();
    }
    const onUnload = () => {
      if (!closedRef.current) {
        sendWs({ type: "webrtc_hangup", chat_id: chatId });
      }
    };
    window.addEventListener("pagehide", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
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
      if (sigType === "webrtc_ice_restart" && !isIncoming && pc && connectedRef.current && !negotiatingRef.current && pc.signalingState === "stable") {
        (async () => {
          negotiatingRef.current = true;
          try {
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
      if (sigType === "call_declined" || sig.reason === "declined") {
        endAndClose("Người nhận đã từ chối cuộc gọi", false, "CALL_DECLINED");
        return;
      }
      if (sigType === "webrtc_hangup") {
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
            sendWs({ type: "webrtc_offer", sdp: localOfferRef.current, video });
          } else if (isIncoming && pc?.localDescription) {
            sendWs({ type: "webrtc_answer", sdp: pc.localDescription });
          }
          const pool = localIcePoolRef.current.length > 0 ? localIcePoolRef.current : (localIceHistoryRef.current as RTCIceCandidateInit[]);
          for (const cand of pool) {
            sendWs({ type: "webrtc_ice", candidate: cand });
          }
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
            .then(() => flushRemoteIce(pc))
            .catch(() => {})
            .finally(() => {
              negotiatingRef.current = false;
            });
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
  }, [signalQueue, isIncoming, ringing, video, attachRemoteOfferAndAnswer, clearCallRingers, endAndClose, sendWs, stopRingtone]);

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
    apiFetch("/api/calls/ring", {
      method: "POST",
      body: JSON.stringify({
        chat_id: chatId,
        ...(callId ? { call_id: callId } : {}),
        video,
        missed: isMissing,
        declined: isDeclining,
        ended: !isDeclining && !isMissing,
        duration_sec: durSec,
      }),
    }).catch(() => {});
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
      className={`fixed inset-0 z-[130] h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#020617] flex items-center justify-center ${
        isFullScreen ? "p-0" : "p-0 sm:p-5 bg-[#020617]/90 backdrop-blur-md"
      }`}
    >
      <div
        className={`relative w-full flex flex-col overflow-hidden bg-[#020617] ${
          isFullScreen
            ? "h-dvh rounded-none"
            : "h-dvh sm:h-[88dvh] sm:max-w-5xl sm:rounded-3xl sm:border sm:border-slate-800 sm:shadow-2xl"
        }`}
      >
        {/* TOP FLOATING HEADER */}
        <div className="absolute top-0 inset-x-0 z-20 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-4 bg-gradient-to-b from-slate-950/95 via-slate-950/60 to-transparent flex items-start justify-between gap-2 pointer-events-auto">
          <div className="min-w-0 flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-full bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-sky-300 font-bold text-sm shrink-0 shadow">
              {(chatTitle || "H").trim().charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="font-extrabold text-white text-base sm:text-lg truncate drop-shadow">
                  {chatTitle}
                </h3>
                <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-semibold text-emerald-300 shrink-0">
                  E2EE
                </span>
              </div>
              <div className="text-xs text-emerald-400 flex items-center gap-1.5 mt-0.5 font-medium flex-wrap">
                <Wifi className="w-3.5 h-3.5 shrink-0" />
                <span>{connectedRef.current ? `${status} • ${mm}:${ss}` : status}</span>
                {connectedRef.current && weakSignal && !reconnecting && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px]">
                    Tín hiệu yếu
                  </span>
                )}
                {reconnecting && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] animate-pulse">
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
                className="px-3 py-1.5 rounded-full bg-slate-900/85 border border-slate-700/80 text-[11px] font-semibold text-sky-300 hover:bg-slate-800 backdrop-blur shadow"
              >
                {fitMode === "contain" ? "Toàn khung" : "Lấp đầy"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsFullScreen((f) => !f)}
              title={isFullScreen ? "Thu gọn cửa sổ" : "Mở toàn màn hình"}
              className="hidden sm:flex p-2 rounded-full bg-slate-900/85 border border-slate-700/80 text-slate-200 hover:bg-slate-800 backdrop-blur"
            >
              {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {ringing ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-6 bg-[#020617]">
            <div className="w-24 h-24 rounded-full ai-neon-pill ai-sonar-dot text-emerald-400 flex items-center justify-center">
              <PhoneIncoming className="w-11 h-11" />
            </div>
            <div>
              <div className="text-xl font-extrabold ai-neon-text">{chatTitle}</div>
              <div className="text-xs text-slate-400 mt-1.5">
                {video ? "Đang gọi Video cho bạn..." : "Đang gọi Thoại cho bạn..."}
              </div>
            </div>
            <div className="flex items-center gap-4 pt-2">
              <button
                onClick={handleHangup}
                className="px-6 py-3.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-2 shadow-lg shadow-rose-950/50"
              >
                <PhoneOff className="w-5 h-5" /> Từ chối
              </button>
              <button
                onClick={handleAcceptCall}
                className="px-6 py-3.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-2 shadow-lg shadow-emerald-950/50"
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
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-slate-400 bg-[#020617]">
                  <div className="w-20 h-20 rounded-full ai-neon-pill ai-sonar-dot flex items-center justify-center text-sky-300">
                    <User className="w-10 h-10" />
                  </div>
                  <span className="text-xs">{status}</span>
                </div>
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
                className={`w-28 h-40 sm:w-44 sm:h-32 rounded-2xl border-2 border-sky-400/75 shadow-2xl shadow-black/80 absolute right-3.5 bottom-28 bg-slate-950 z-20 overflow-hidden cursor-grab active:cursor-grabbing select-none ${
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
                <div className="absolute bottom-1.5 inset-x-1.5 flex items-center justify-between px-2 py-0.5 rounded-full bg-slate-950/75 backdrop-blur text-[10px] text-slate-200 pointer-events-none">
                  <span>Bạn</span>
                  <span className="text-sky-300">⇄ Kéo</span>
                </div>
              </div>
            </div>

            {/* BOTTOM FLOATING CONTROL DOCK */}
            <div className={`absolute bottom-0 inset-x-0 z-20 px-3 sm:px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-slate-950/95 via-slate-950/75 to-transparent flex-nowrap items-center justify-center gap-2 sm:gap-3.5 ${isAndroidPip ? "hidden" : "flex"}`}>
              <button
                onClick={toggleMic}
                title={micOn ? "Tắt Micro" : "Bật Micro"}
                className={`shrink-0 p-3 sm:p-3.5 rounded-full backdrop-blur transition ${micOn ? "bg-slate-800/90 text-white hover:bg-slate-700" : "bg-amber-500/25 text-amber-300 border border-amber-500/40"}`}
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
                className={`shrink-0 whitespace-nowrap p-3 sm:px-3.5 sm:py-3.5 rounded-full backdrop-blur transition flex items-center justify-center gap-1.5 text-xs font-medium ${
                  audioRoute === "bluetooth"
                    ? "bg-sky-500/25 text-sky-300 border border-sky-500/40"
                    : audioRoute === "speaker"
                    ? "bg-emerald-500/25 text-emerald-300 border border-emerald-500/40"
                    : "bg-slate-800/90 text-white hover:bg-slate-700"
                }`}
              >
                {audioRoute === "bluetooth" ? (
                  <>
                    <Bluetooth className="w-5 h-5" />
                    <span className="hidden sm:inline">Bluetooth</span>
                  </>
                ) : audioRoute === "speaker" ? (
                  <>
                    <Volume2 className="w-5 h-5" />
                    <span className="hidden sm:inline">Loa ngoài</span>
                  </>
                ) : (
                  <>
                    <Volume1 className="w-5 h-5" />
                    <span className="hidden sm:inline">Loa trong</span>
                  </>
                )}
              </button>

              {video && (
                <>
                  <button
                    onClick={toggleCam}
                    title={camOn ? "Tắt Camera" : "Bật Camera"}
                    className={`shrink-0 p-3 sm:p-3.5 rounded-full backdrop-blur transition ${camOn ? "bg-slate-800/90 text-white hover:bg-slate-700" : "bg-amber-500/25 text-amber-300 border border-amber-500/40"}`}
                  >
                    {camOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
                  </button>

                  <button
                    onClick={handleSwitchCamera}
                    disabled={switchingCam}
                    title="Đổi camera trước / sau"
                    className="shrink-0 p-3 sm:p-3.5 rounded-full bg-slate-800/90 text-white hover:bg-slate-700 backdrop-blur transition"
                  >
                    <RefreshCw className={`w-5 h-5 ${switchingCam ? "animate-spin" : ""}`} />
                  </button>

                  <button
                    onClick={handleShareScreen}
                    title="Chia sẻ màn hình"
                    className="hidden sm:flex p-3.5 rounded-full bg-slate-800/90 text-white hover:bg-slate-700 backdrop-blur transition"
                  >
                    <MonitorUp className="w-5 h-5" />
                  </button>
                </>
              )}

              <button
                onClick={handleHangup}
                className="shrink-0 whitespace-nowrap px-4 sm:px-6 py-3 sm:py-3.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold flex items-center justify-center gap-1.5 sm:gap-2 shadow-lg shadow-rose-950/60 transition"
              >
                <PhoneOff className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                <span>Kết thúc</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
