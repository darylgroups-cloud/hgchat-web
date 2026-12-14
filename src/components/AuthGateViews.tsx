import React from "react";
import { Lock } from "lucide-react";
import { LegalModal } from "./LegalModal";

interface AuthLoginViewProps {
  authError: string;
  authBusy: boolean;
  emailInput: string;
  setEmailInput: (v: string) => void;
  passInput: string;
  setPassInput: (v: string) => void;
  authMode: "login" | "register";
  setAuthMode: (m: "login" | "register") => void;
  legalTab: "terms" | "privacy" | "tech" | null;
  setLegalTab: (t: "terms" | "privacy" | "tech" | null) => void;
  onGoogleAuth: () => void;
  onEmailAuth: (e: React.FormEvent) => void;
}

export const AuthLoginView: React.FC<AuthLoginViewProps> = ({
  authError,
  authBusy,
  emailInput,
  setEmailInput,
  passInput,
  setPassInput,
  authMode,
  setAuthMode,
  legalTab,
  setLegalTab,
  onGoogleAuth,
  onEmailAuth,
}) => {
  return (
    <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl hg-modal-surface p-6 sm:p-8 space-y-6 animate-hg-modal">
        <div className="text-center space-y-2.5">
          <div className="w-16 h-16 mx-auto rounded-3xl hg-carbon-medallion flex items-center justify-center">
            <img src="/logo.png" alt="HG CHAT" className="w-12 h-12 rounded-2xl object-cover" />
          </div>
          <h1 className="text-2xl font-black tracking-tight hg-brand-gradient">HG CHAT</h1>
          <p className="text-xs hg-text-muted">Nhắn tin riêng tư Zero-Knowledge E2EE, gọi thoại & video tốc độ cao</p>
        </div>

        {authError && (
          <div className="p-3 rounded-2xl bg-rose-500/12 border border-rose-400/30 text-xs text-rose-300">
            {authError}
          </div>
        )}

        <button
          type="button"
          disabled={authBusy}
          onClick={onGoogleAuth}
          className="w-full py-3 px-4 rounded-2xl bg-white text-zinc-900 font-semibold text-sm hover:bg-zinc-100 transition shadow-lg shadow-black/20 hg-press"
        >
          Tiếp tục nhanh với Google
        </button>

        <form onSubmit={onEmailAuth} className="space-y-3 hg-safe-bottom">
          <input
            type="email"
            required
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder="Email đăng nhập"
            className="w-full px-3.5 py-2.5 rounded-2xl hg-input text-sm"
          />
          <input
            type="password"
            required
            value={passInput}
            onChange={(e) => setPassInput(e.target.value)}
            placeholder="Mật khẩu"
            className="w-full px-3.5 py-2.5 rounded-2xl hg-input text-sm"
          />
          <button
            type="submit"
            disabled={authBusy}
            className="w-full py-3 rounded-2xl hg-btn-primary font-semibold text-sm"
          >
            {authMode === "login" ? "Đăng nhập bằng Email" : "Đăng ký tài khoản mới"}
          </button>
        </form>

        <div className="text-center">
          <button
            type="button"
            onClick={() => setAuthMode(authMode === "login" ? "register" : "login")}
            className="text-xs hg-accent-text hover:underline font-medium"
          >
            {authMode === "login" ? "Chưa có tài khoản? Đăng ký ngay" : "Đã có tài khoản? Đăng nhập"}
          </button>
        </div>

        <div className="pt-3 border-t border-white/[0.08] text-center space-y-1.5 text-[11px] hg-text-muted">
          <p>Bằng việc tiếp tục, bạn đồng ý với quy định của HG CHAT:</p>
          <div className="flex items-center justify-center gap-3 hg-accent-text font-medium">
            <button type="button" onClick={() => setLegalTab("terms")} className="hover:underline">
              Điều khoản sử dụng
            </button>
            <span className="opacity-40">•</span>
            <button type="button" onClick={() => setLegalTab("privacy")} className="hover:underline">
              Chính sách bảo mật
            </button>
            <span className="opacity-40">•</span>
            <button type="button" onClick={() => setLegalTab("tech")} className="hover:underline">
              Công nghệ
            </button>
          </div>
        </div>
      </div>
      {legalTab && <LegalModal initialTab={legalTab} onClose={() => setLegalTab(null)} />}
    </div>
  );
};

interface PinLockViewProps {
  hasPendingCall: boolean;
  pinAttempt: string;
  onPinChange: (v: string) => void;
}

export const PinLockView: React.FC<PinLockViewProps> = ({
  hasPendingCall,
  pinAttempt,
  onPinChange,
}) => {
  return (
    <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
      <div className="w-full max-w-xs rounded-3xl hg-modal-surface p-6 text-center space-y-4 animate-hg-modal">
        <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center mx-auto text-indigo-400">
          <Lock className="w-6 h-6" />
        </div>
        {hasPendingCall && (
          <div className="px-3 py-2 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-xs font-semibold animate-pulse">
            Cuộc gọi đến — Nhập mã PIN để vào cuộc gọi ngay
          </div>
        )}
        <h2 className="font-bold text-base">Nhập mã PIN mở khóa HG CHAT</h2>
        <input
          type="password"
          inputMode="numeric"
          autoFocus
          maxLength={6}
          value={pinAttempt}
          onChange={(e) => onPinChange(e.target.value.replace(/\D/g, ""))}
          placeholder="••••••"
          className="w-full text-center tracking-[0.5em] font-mono text-lg py-2.5 rounded-2xl hg-input"
        />
      </div>
    </div>
  );
};

interface TwoFaVerifyViewProps {
  twoFaInput: string;
  setTwoFaInput: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const TwoFaVerifyView: React.FC<TwoFaVerifyViewProps> = ({
  twoFaInput,
  setTwoFaInput,
  onSubmit,
}) => {
  return (
    <div className="min-h-dvh hg-chat-canvas hg-text-main flex items-center justify-center p-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm rounded-3xl hg-modal-surface p-6 space-y-4 text-center hg-safe-bottom animate-hg-modal">
        <h2 className="font-bold text-base">Xác thực bảo mật 2 lớp (2FA)</h2>
        <p className="text-xs hg-text-muted">Nhập mã 6 số từ ứng dụng Authenticator của bạn</p>
        <input
          maxLength={6}
          value={twoFaInput}
          onChange={(e) => setTwoFaInput(e.target.value.replace(/\D/g, ""))}
          placeholder="000000"
          className="w-full text-center font-mono text-xl tracking-widest py-3 rounded-2xl hg-input"
        />
        <button
          type="submit"
          className="w-full py-3 rounded-2xl hg-btn-primary font-semibold text-sm"
        >
          Xác nhận
        </button>
      </form>
    </div>
  );
};
