import React, { useState } from "react";
import { Mail, Lock, User, KeyRound, LogOut } from "lucide-react";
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
      <div className="min-h-dvh flex items-center justify-center ai-aurora-bg p-4">
        <div className="w-full max-w-md rounded-3xl ai-neon-card p-6 sm:p-7">
          <div className="flex items-center gap-3 mb-5">
            <div className="p-3 rounded-2xl ai-neon-pill text-sky-400">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold ai-neon-text">Xác thực 2 lớp (2FA)</h1>
              <p className="text-xs text-slate-400">Thiết bị mới cần nhập mã 6 số từ ứng dụng Authenticator</p>
            </div>
          </div>

          {error && <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">{error}</div>}

          <form onSubmit={handleVerify2FA} className="space-y-4">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
              placeholder="000000"
              className="w-full text-center tracking-[0.5em] text-2xl font-mono px-4 py-3 rounded-2xl bg-slate-950/90 border border-slate-700 focus:border-sky-400 focus:outline-none text-sky-300"
            />
            <button
              type="submit"
              disabled={loading || totpCode.length !== 6}
              className="w-full py-3 rounded-2xl ai-btn-neon disabled:opacity-50 font-semibold text-white transition"
            >
              {loading ? "Đang kiểm tra..." : "Xác nhận thiết bị"}
            </button>
          </form>

          <button
            onClick={() => logoutFirebase()}
            className="mt-4 w-full flex items-center justify-center gap-2 text-xs text-slate-400 hover:text-slate-200 py-2"
          >
            <LogOut className="w-4 h-4" /> Đăng xuất tài khoản khác
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex items-center justify-center ai-aurora-bg p-4">
      <div className="w-full max-w-md rounded-3xl ai-neon-card p-7">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-1.5 rounded-2xl ai-neon-pill">
            <img src="/logo.png" alt="HG CHAT" className="w-11 h-11 rounded-xl object-cover" />
          </div>
          <div>
            <h1 className="text-2xl font-black tracking-tight ai-neon-text">HG CHAT</h1>
            <p className="text-xs text-slate-400">Nhắn tin & Gọi Video bảo mật, tốc độ cao</p>
          </div>
        </div>

        {error && <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">{error}</div>}

        <button
          type="button"
          onClick={handleGoogle}
          disabled={loading}
          className="w-full py-3 px-4 rounded-2xl bg-white hover:bg-slate-100 text-slate-900 font-bold flex items-center justify-center gap-2 shadow-lg shadow-sky-500/10 transition mb-5"
        >
          <span>Tiếp tục nhanh với Google</span>
        </button>

        <div className="relative flex py-2 items-center mb-5">
          <div className="flex-grow border-t border-slate-800" />
          <span className="flex-shrink mx-3 text-[11px] text-slate-500 uppercase tracking-wider">Hoặc tài khoản riêng</span>
          <div className="flex-grow border-t border-slate-800" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          {isRegister && (
            <div className="relative">
              <User className="w-4 h-4 text-sky-400/70 absolute left-3.5 top-3.5" />
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Tên hiển thị của bạn"
                className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 focus:border-sky-400 focus:outline-none text-sm transition"
              />
            </div>
          )}

          <div className="relative">
            <Mail className="w-4 h-4 text-sky-400/70 absolute left-3.5 top-3.5" />
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Địa chỉ Email"
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 focus:border-sky-400 focus:outline-none text-sm transition"
            />
          </div>

          <div className="relative">
            <Lock className="w-4 h-4 text-sky-400/70 absolute left-3.5 top-3.5" />
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu (tối thiểu 6 ký tự)"
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 focus:border-sky-400 focus:outline-none text-sm transition"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-2xl ai-btn-neon disabled:opacity-50 font-bold text-white text-sm transition"
          >
            {loading ? "Đang xử lý..." : isRegister ? "Tạo tài khoản mới" : "Đăng nhập"}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-slate-400">
          {isRegister ? "Đã có tài khoản?" : "Chưa có tài khoản?"}{" "}
          <button
            type="button"
            onClick={() => {
              setIsRegister(!isRegister);
              setError("");
            }}
            className="text-sky-400 hover:text-sky-300 hover:underline font-semibold"
          >
            {isRegister ? "Đăng nhập ngay" : "Đăng ký miễn phí"}
          </button>
        </p>
      </div>
    </div>
  );
};
