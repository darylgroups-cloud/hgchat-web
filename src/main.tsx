import "./lib/theme";
import { installInstantApiCache } from "./lib/instantCache";
installInstantApiCache();
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { getHgWasm } from "./lib/hgProto";
getHgWasm().catch(() => {});
import "./index.css";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error || "Lỗi hiển thị không xác định"),
    };
  }

  private handleReload = () => {
    try {
      sessionStorage.removeItem("hg_pending_call");
    } catch {}
    window.location.reload();
  };

  private handleHardReset = async () => {
    try {
      sessionStorage.clear();
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {}
    window.location.href = "/";
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh bg-[#020617] text-slate-100 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-slate-900/90 border border-slate-800 p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto font-bold text-lg">
              !
            </div>
            <div className="space-y-1.5">
              <h2 className="font-bold text-base text-white">HG CHAT vừa gặp sự cố hiển thị</h2>
              <p className="text-xs text-slate-400">
                Ứng dụng đã tự động chặn treo màn hình. Bấm tải lại để tiếp tục cuộc trò chuyện.
              </p>
            </div>
            {this.state.message && (
              <div className="text-[11px] font-mono text-rose-300/90 bg-slate-950/90 border border-slate-800 rounded-xl p-2.5 break-words text-left max-h-24 overflow-y-auto">
                {this.state.message}
              </div>
            )}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold transition"
              >
                Tải lại ứng dụng
              </button>
              <button
                type="button"
                onClick={this.handleHardReset}
                className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-medium transition"
              >
                Làm mới bộ nhớ đệm & tải lại
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

if (typeof window !== "undefined" && "serviceWorker" in navigator && !/HgChatAndroid/i.test(navigator.userAgent)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
