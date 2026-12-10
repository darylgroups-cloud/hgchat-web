export type CallSignalQuality = "good" | "fair" | "poor" | "unknown";
export type CallRouteType = "P2P" | "STUN" | "TURN" | "SFU" | "Đang dò";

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
  routeType: CallRouteType;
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

  reset(): void {
    this.prevPacketsLost = 0;
    this.prevPacketsRecv = 0;
    this.initialized = false;
  }

  async sample(pc: RTCPeerConnection): Promise<CallNetworkMetrics> {
    let rttMs: number | null = null;
    let jitterMs: number | null = null;
    let totalLost = 0;
    let totalRecv = 0;
    let routeType: CallRouteType = "Đang dò";

    try {
      const stats = await pc.getStats();
      const localCandidates = new Map<string, string>();
      const remoteCandidates = new Map<string, string>();
      const candidatePairs = new Map<string, RTCStats & Record<string, unknown>>();
      let selectedPairId = "";
      let nominatedPair: (RTCStats & Record<string, unknown>) | null = null;
      let succeededPair: (RTCStats & Record<string, unknown>) | null = null;

      stats.forEach((rawReport) => {
        const report = rawReport as RTCStats & Record<string, unknown>;
        if (report.type === "local-candidate") {
          localCandidates.set(report.id, String(report.candidateType || ""));
        } else if (report.type === "remote-candidate") {
          remoteCandidates.set(report.id, String(report.candidateType || ""));
        } else if (report.type === "transport" && report.selectedCandidatePairId) {
          selectedPairId = String(report.selectedCandidatePairId);
        } else if (report.type === "candidate-pair") {
          candidatePairs.set(report.id, report);
          if (report.nominated && report.state === "succeeded") {
            nominatedPair = report;
          } else if (report.state === "succeeded" && !succeededPair) {
            succeededPair = report;
          }
        } else if (report.type === "inbound-rtp" && !report.isRemote) {
          if (typeof report.packetsLost === "number") totalLost += Math.max(0, report.packetsLost);
          if (typeof report.packetsReceived === "number") totalRecv += Math.max(0, report.packetsReceived);
          if (typeof report.jitter === "number") {
            const j = Math.round(report.jitter * 1000);
            if (jitterMs === null || j > jitterMs) jitterMs = j;
          }
        } else if (report.type === "remote-inbound-rtp" && rttMs === null) {
          if (typeof report.roundTripTime === "number") {
            rttMs = Math.round(report.roundTripTime * 1000);
          }
        }
      });

      const activePair =
        (selectedPairId ? candidatePairs.get(selectedPairId) : undefined) ||
        nominatedPair ||
        succeededPair;

      if (activePair) {
        if (typeof activePair.currentRoundTripTime === "number") {
          rttMs = Math.round(activePair.currentRoundTripTime * 1000);
        }
        const localType = localCandidates.get(String(activePair.localCandidateId || "")) || "";
        const remoteType = remoteCandidates.get(String(activePair.remoteCandidateId || "")) || "";

        if (localType === "relay" || remoteType === "relay") {
          routeType = "TURN";
        } else if (
          localType === "srflx" ||
          localType === "prflx" ||
          remoteType === "srflx" ||
          remoteType === "prflx"
        ) {
          routeType = "STUN";
        } else if (localType === "host" || remoteType === "host") {
          routeType = "P2P";
        }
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
