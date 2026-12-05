let sharedCtx: AudioContext | null = null;
let ringbackTimer: number | null = null;
let lastEndToneAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    sharedCtx = new Ctx();
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function playRingbackPulse(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.055, now + 0.03);
    gain.gain.setValueAtTime(0.055, now + 1.12);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);
    gain.connect(ctx.destination);

    [440, 480].forEach((freq) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 1.22);
    });
  } catch {}
}

export function startRingback(): void {
  stopRingback();
  playRingbackPulse();
  ringbackTimer = window.setInterval(playRingbackPulse, 3800);
}

export function stopRingback(): void {
  if (ringbackTimer !== null) {
    window.clearInterval(ringbackTimer);
    ringbackTimer = null;
  }
}

export function forceStopAllCallAudio(): void {
  stopRingback();
  if (sharedCtx) {
    try {
      if (sharedCtx.state !== "closed") {
        sharedCtx.close().catch(() => {});
      }
    } catch {}
    sharedCtx = null;
  }
}

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__hgStopAllCallAudio = forceStopAllCallAudio;
}

export function playEndCallTone(): void {
  const nowMs = Date.now();
  if (nowMs - lastEndToneAt < 1500) return;
  lastEndToneAt = nowMs;
  stopRingback();

  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const notes = [
      { freq: 480, start: 0, dur: 0.13 },
      { freq: 360, start: 0.17, dur: 0.18 },
    ];
    notes.forEach(({ freq, start, dur }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.exponentialRampToValueAtTime(0.07, now + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    });
  } catch {}
}
