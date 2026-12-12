export function normalizeSdp(raw: unknown, fallbackType: "offer" | "answer"): RTCSessionDescriptionInit | null {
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

export const sfuLog = (stage: string, detail?: Record<string, unknown>) => {
  const ts = new Date().toISOString().slice(11, 23);
  if (detail) {
    console.info(`[HG-SFU ${ts}] ${stage}`, detail);
  } else {
    console.info(`[HG-SFU ${ts}] ${stage}`);
  }
};
