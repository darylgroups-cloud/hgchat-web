export type CallSignalQuality = "good" | "fair" | "poor" | "unknown";

export type CallLogCode =
  | "CALL_RINGING_OUT"
  | "CALL_RINGING_IN"
  | "CALL_CONNECTING"
  | "CALL_CONNECTED"
  | "CALL_RECONNECTING"
  | "SIGNAL_GOOD"
  | "SIGNAL_FAIR"
  | "SIGNAL_POOR"
  | "CALL_BUSY"
  | "CALL_DECLINED"
  | "CALL_MISSED"
  | "CALL_ENDED"
  | "CALL_ERROR";

export interface CallLogEntry {
  ts: string;
  code: CallLogCode;
  label: string;
  detail?: string;
}

export interface CallNetworkMetrics {
  quality: CallSignalQuality;
  label: string;
  rttMs: number | null;
  packetLossPct: number | null;
  jitterMs: number | null;
  routeType: "P2P" | "TURN" | "Đang dò";
}

export function formatTimeHms(d = new Date()): string {
  return d.toTimeString().slice(0, 8);
}

export function classifySignalQuality(
  rttMs: number | null,
  packetLossPct: number | null
): { quality: CallSignalQuality; label: string } {
  if (rttMs === null && packetLossPct === null) {
    return { quality: "unknown", label: "Đang đo tín hiệu..." };
  }
  const rtt = rttMs ?? 0;
  const loss = packetLossPct ?? 0;
  if (rtt > 350 || loss > 7) {
    return { quality: "poor", label: "Tín hiệu kém" };
  }
  if (rtt >= 150 || loss >= 2) {
    return { quality: "fair", label: "Tín hiệu yếu" };
  }
  return { quality: "good", label: "Tín hiệu tốt" };
}

export class CallStatsMonitor {
  private prevPacketsLost = 0;
  private prevPacketsRecv = 0;
  private initialized = false;

  async sample(pc: RTCPeerConnection): Promise<CallNetworkMetrics> {
    let rttMs: number | null = null;
    let jitterMs: number | null = null;
    let totalLost = 0;
    let totalRecv = 0;
    let routeType: "P2P" | "TURN" | "Đang dò" = "Đang dò";

    try {
      const stats = await pc.getStats();
      const localCandidates = new Map<string, string>();
      let activeLocalCandId = "";

      stats.forEach((report) => {
        if (report.type === "local-candidate") {
          localCandidates.set(report.id, String(report.candidateType || ""));
        }
      });

      stats.forEach((report) => {
        if (
          report.type === "candidate-pair" &&
          (report.nominated || report.state === "succeeded")
        ) {
          if (typeof report.currentRoundTripTime === "number") {
            rttMs = Math.round(report.currentRoundTripTime * 1000);
          }
          if (report.localCandidateId) {
            activeLocalCandId = String(report.localCandidateId);
          }
        }
        if (report.type === "inbound-rtp" && !report.isRemote) {
          if (typeof report.packetsLost === "number") totalLost += Math.max(0, report.packetsLost);
          if (typeof report.packetsReceived === "number") totalRecv += Math.max(0, report.packetsReceived);
          if (typeof report.jitter === "number") {
            const j = Math.round(report.jitter * 1000);
            if (jitterMs === null || j > jitterMs) jitterMs = j;
          }
        }
        if (report.type === "remote-inbound-rtp" && rttMs === null) {
          if (typeof report.roundTripTime === "number") {
            rttMs = Math.round(report.roundTripTime * 1000);
          }
        }
      });

      if (activeLocalCandId) {
        const cType = localCandidates.get(activeLocalCandId) || "";
        routeType = cType === "relay" ? "TURN" : "P2P";
      }
    } catch {}

    let packetLossPct: number | null = null;
    if (this.initialized && totalRecv >= this.prevPacketsRecv) {
      const dLost = Math.max(0, totalLost - this.prevPacketsLost);
      const dRecv = Math.max(0, totalRecv - this.prevPacketsRecv);
      const denom = dLost + dRecv;
      packetLossPct = denom > 0 ? Number(((dLost / denom) * 100).toFixed(1)) : 0;
    } else if (totalRecv > 0) {
      packetLossPct = Number(((totalLost / (totalLost + totalRecv)) * 100).toFixed(1));
    }
    this.prevPacketsLost = totalLost;
    this.prevPacketsRecv = totalRecv;
    this.initialized = true;

    const { quality, label } = classifySignalQuality(rttMs, packetLossPct);
    return { quality, label, rttMs, packetLossPct, jitterMs, routeType };
  }
}
