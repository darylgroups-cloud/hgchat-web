import React, { useState } from "react";
import { Mail, Lock, User, KeyRound, LogOut, ShieldCheck, ArrowRight } from "lucide-react";
import { loginWithGoogle, loginWithEmail, registerWithEmail, logoutFirebase } from "../../lib/firebase";
import { apiFetch } from "../../lib/api";

interface AuthScreenProps {
  requires2FA: boolean;
  onVerified2FA: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ requires2FA, onVerified2FA }) => {
  const [isRegister, setIsRegister] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (isRegister) {
        await registerWithEmail(email, password, displayName);
      } else {
        await loginWithEmail(email, password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xác thực tài khoản");
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError("");
    setLoading(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Đăng nhập Google thất bại");
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await apiFetch("/api/2fa/verify", {
        method: "POST",
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      onVerified2FA();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mã 2FA không hợp lệ");
    } finally {
      setLoading(false);
    }
  };

  if (requires2FA) {
    return (
      <div className="min-h-dvh flex items-center justify-center hg-chat-canvas p-4 relative overflow-hidden">
        <div className="w-full max-w-md rounded-3xl hg-modal-surface p-6 sm:p-8 animate-hg-modal">
          <div className="flex items-center gap-3.5 mb-6">
            <div className="w-12 h-12 rounded-2xl bg-indigo-500/12 border border-indigo-400/25 flex items-center justify-center text-indigo-400 shrink-0">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold hg-brand-gradient">Xác thực 2 lớp (2FA)</h1>
              <p className="text-xs hg-text-muted mt-0.5">
                Nhập mã 6 số từ ứng dụng Authenticator để xác nhận thiết bị
              </p>
            </div>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-2xl bg-rose-500/12 border border-rose-400/30 text-rose-300 text-xs animate-hg-fade">
              {error}
            </div>
          )}

          <form onSubmit={handleVerify2FA} className="space-y-4">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
              placeholder="000000"
              className="w-full text-center tracking-[0.55em] text-2xl font-mono px-4 py-3.5 rounded-2xl hg-input text-indigo-300"
            />
            <button
              type="submit"
              disabled={loading || totpCode.length !== 6}
              className="w-full py-3 rounded-2xl hg-btn-primary disabled:opacity-50 font-semibold text-sm flex items-center justify-center gap-2"
            >
              <span>{loading ? "Đang kiểm tra..." : "Xác nhận thiết bị"}</span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          <button
            type="button"
            onClick={() => logoutFirebase()}
            className="mt-5 w-full flex items-center justify-center gap-2 text-xs hg-text-muted hover:hg-text-main py-2 transition"
          >
            <LogOut className="w-3.5 h-3.5" /> Đăng xuất tài khoản khác
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex items-center justify-center hg-chat-canvas p-4 relative overflow-hidden">
      <div className="w-full max-w-md rounded-3xl hg-modal-surface p-6 sm:p-8 animate-hg-modal">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3.5">
            <div className="p-1 rounded-2xl bg-gradient-to-br from-indigo-500/30 to-blue-500/20 border border-indigo-400/30 shadow-lg">
              <img src="/logo.png" alt="HG CHAT" className="w-11 h-11 rounded-xl object-cover" />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight hg-brand-gradient">HG CHAT</h1>
              <p className="text-xs hg-text-muted">Nhắn tin & Gọi Video bảo mật đầu cuối</p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/12 border border-emerald-400/25 text-emerald-300 text-[10px] font-semibold">
            <ShieldCheck className="w-3 h-3" /> E2EE
          </span>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-2xl bg-rose-500/12 border border-rose-400/30 text-rose-300 text-xs animate-hg-fade">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogle}
          disabled={loading}
          className="w-full py-3 px-4 rounded-2xl bg-white hover:bg-zinc-100 text-zinc-900 font-semibold text-sm flex items-center justify-center gap-2.5 shadow-lg shadow-black/25 transition hg-press disabled:opacity-60 mb-5"
        >
          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
            <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.22 1.18-3.24 0-5.99-2.19-6.97-5.13H1.02v3.14C3.05 21.2 7.24 24 12 24Z" />
            <path fill="#FBBC05" d="M5.03 14.04c-.25-.74-.39-1.54-.39-2.36 0-.82.14-1.62.39-2.36V6.18H1.02C.37 7.47 0 8.93 0 10.48s.37 3.01 1.02 4.3l4.01-3.14Z" />
            <path fill="#EA4335" d="M12 4.75c1.79 0 3.41.62 4.68 1.82l3.51-3.51C18.07 1.19 15.3 0 12 0 7.24 0 3.05 2.8 1.02 6.82l4.01 3.14c.98-2.94 3.73-5.21 6.97-5.21Z" />
          </svg>
          <span>Tiếp tục nhanh với Google</span>
        </button>

        <div className="relative flex py-1.5 items-center mb-5">
          <div className="flex-grow border-t border-white/[0.08]" />
          <span className="flex-shrink mx-3 text-[11px] hg-text-muted uppercase tracking-wider font-medium">
            Hoặc tài khoản riêng
          </span>
          <div className="flex-grow border-t border-white/[0.08]" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3">
          {isRegister && (
            <div className="relative group">
              <User className="w-4 h-4 hg-text-muted group-focus-within:text-indigo-400 transition-colors absolute left-3.5 top-3" />
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Tên hiển thị của bạn"
                className="w-full pl-10 pr-4 py-2.5 rounded-2xl hg-input text-sm"
              />
            </div>
          )}

          <div className="relative group">
            <Mail className="w-4 h-4 hg-text-muted group-focus-within:text-indigo-400 transition-colors absolute left-3.5 top-3" />
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Địa chỉ Email"
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl hg-input text-sm"
            />
          </div>

          <div className="relative group">
            <Lock className="w-4 h-4 hg-text-muted group-focus-within:text-indigo-400 transition-colors absolute left-3.5 top-3" />
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu (tối thiểu 6 ký tự)"
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl hg-input text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 mt-1 rounded-2xl hg-btn-primary disabled:opacity-50 font-semibold text-sm flex items-center justify-center gap-2"
          >
            <span>{loading ? "Đang xử lý..." : isRegister ? "Tạo tài khoản mới" : "Đăng nhập"}</span>
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        <p className="mt-5 text-center text-xs hg-text-muted">
          {isRegister ? "Đã có tài khoản?" : "Chưa có tài khoản?"}{" "}
          <button
            type="button"
            onClick={() => {
              setIsRegister(!isRegister);
              setError("");
            }}
            className="text-indigo-400 hover:text-indigo-300 hover:underline font-semibold transition"
          >
            {isRegister ? "Đăng nhập ngay" : "Đăng ký miễn phí"}
          </button>
        </p>
      </div>
    </div>
  );
};
