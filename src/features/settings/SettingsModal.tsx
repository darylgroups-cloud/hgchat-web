import React, { useState } from "react";
import { X, User, Clock, Shield, Smartphone, KeyRound, Lock, Check, BellRing, MapPin, FileText } from "lucide-react";
import { LegalModal } from "../../components/LegalModal";
import { DeviceSession, UserProfile, UserSettings } from "../../types/chat";
import { apiFetch } from "../../lib/api";
import { isPushUserDisabled, sendTestPushNotification, subscribeWebPush, unsubscribeWebPush } from "../../lib/push";

interface SettingsModalProps {
  user: UserProfile;
  settings: UserSettings | null;
  devices: DeviceSession[];
  currentDeviceId: string;
  onClose: () => void;
  onRefresh: () => void;
}

const ToggleSwitch: React.FC<{ checked: boolean; onChange: (val: boolean) => void }> = ({ checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`w-11 h-6 rounded-full transition p-0.5 shrink-0 ${checked ? "bg-sky-500" : "bg-slate-800 border border-slate-700"}`}
  >
    <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0"}`} />
  </button>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  user,
  settings,
  devices,
  currentDeviceId,
  onClose,
  onRefresh,
}) => {
  const [tab, setTab] = useState<"profile" | "storage" | "security">("profile");
  const [displayName, setDisplayName] = useState(user.display_name);
  const [username, setUsername] = useState(user.username);
  const [bio, setBio] = useState(user.bio);

  const [retentionDays, setRetentionDays] = useState(settings?.default_retention_days ?? 29);
  const [whoMsg, setWhoMsg] = useState(settings?.who_can_message ?? "everyone");
  const [whoCall, setWhoCall] = useState(settings?.who_can_call ?? "everyone");
  const [hideOnline, setHideOnline] = useState(settings?.hide_online_status ?? 0);
  const [gpsEnabled, setGpsEnabled] = useState(() => localStorage.getItem("rg_gps_disabled") !== "1");
  const [pushEnabled, setPushEnabled] = useState(() => !isPushUserDisabled() && typeof Notification !== "undefined" && Notification.permission === "granted");

  const [totpSecret, setTotpSecret] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [pinInput, setPinInput] = useState(localStorage.getItem("rg_lock_pin") || "");
  const [notice, setNotice] = useState("");
  const [legalTab, setLegalTab] = useState<"privacy" | "terms" | "tech" | null>(null);
  const [saving, setSaving] = useState(false);

  const handleToggleGps = (enabled: boolean) => {
    setGpsEnabled(enabled);
    if (enabled) {
      localStorage.removeItem("rg_gps_disabled");
      setNotice("Đã bật chia sẻ vị trí GPS");
    } else {
      localStorage.setItem("rg_gps_disabled", "1");
      setNotice("Đã tắt định vị GPS trên thiết bị này");
    }
    window.dispatchEvent(new Event("rg_prefs_changed"));
  };

  const handleTogglePush = async (enabled: boolean) => {
    try {
      if (enabled) {
        await subscribeWebPush();
        setPushEnabled(true);
        setNotice("Đã bật thông báo đẩy cho thiết bị này");
      } else {
        await unsubscribeWebPush();
        setPushEnabled(false);
        setNotice("Đã tắt thông báo đẩy trên thiết bị này");
      }
      window.dispatchEvent(new Event("rg_prefs_changed"));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Không thể thay đổi quyền thông báo");
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setNotice("");
    try {
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          display_name: displayName,
          username,
          bio,
          default_retention_days: retentionDays,
          who_can_message: whoMsg,
          who_can_call: whoCall,
          hide_online_status: hideOnline,
        }),
      });
      setNotice("Đã lưu cài đặt thành công");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi lưu cài đặt");
    } finally {
      setSaving(false);
    }
  };

  const handleTestPush = async () => {
    setNotice("Đang gửi chuông thông báo thử...");
    try {
      await subscribeWebPush();
      setPushEnabled(true);
      const sent = await sendTestPushNotification();
      setNotice(
        sent > 0
          ? "Đã gửi chuông thử! Hãy khóa màn hình hoặc thoát ra màn hình chính để kiểm tra."
          : "Đã đăng ký thiết bị. Hãy bấm lại nút Gửi thử thông báo!"
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi gửi thử thông báo");
    }
  };

  const handleSetup2FA = async () => {
    try {
      const res = await apiFetch<{ secret: string }>("/api/2fa/setup", { method: "POST" });
      setTotpSecret(res.secret);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi tạo khóa 2FA");
    }
  };

  const handleEnable2FA = async () => {
    try {
      await apiFetch("/api/2fa/verify", {
        method: "POST",
        body: JSON.stringify({ code: totpCode }),
      });
      setTotpSecret("");
      setTotpCode("");
      setNotice("Đã kích hoạt bảo mật 2 lớp (2FA)");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Mã xác nhận 2FA sai");
    }
  };

  const handleRevoke = async (deviceId?: string, allOthers?: boolean) => {
    try {
      await apiFetch("/api/devices/revoke", {
        method: "POST",
        body: JSON.stringify({ device_id: deviceId, all_others: allOthers }),
      });
      setNotice("Đã thu hồi phiên thiết bị");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi thu hồi thiết bị");
    }
  };

  const handleSavePin = () => {
    if (pinInput.length === 6) {
      localStorage.setItem("rg_lock_pin", pinInput);
      setNotice("Đã lưu mã PIN khóa màn hình 6 số");
    } else if (pinInput.length === 0) {
      localStorage.removeItem("rg_lock_pin");
      setNotice("Đã tắt mã PIN khóa màn hình");
    } else {
      setNotice("Mã PIN phải đủ 6 chữ số hoặc để trống để tắt");
    }
  };

  return (
    <div className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/logo.png" alt="HG CHAT" className="w-7 h-7 rounded-lg border border-sky-500/30 object-cover" />
            <h2 className="font-bold text-white text-base">Cài đặt HG CHAT</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex border-b border-slate-800 bg-slate-950/50 px-4 gap-2 overflow-x-auto">
          <button
            onClick={() => setTab("profile")}
            className={`py-3 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "profile" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <User className="w-4 h-4" /> Hồ sơ & Danh tính
          </button>
          <button
            onClick={() => setTab("storage")}
            className={`py-3 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "storage" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <Clock className="w-4 h-4" /> Lưu trữ & Riêng tư
          </button>
          <button
            onClick={() => setTab("security")}
            className={`py-3 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "security" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <Shield className="w-4 h-4" /> Thông báo & Bảo mật
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {notice && (
            <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-300 text-xs flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" /> {notice}
            </div>
          )}

          {tab === "profile" && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Tên hiển thị</label>
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-base sm:text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Username định danh (@username)</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-base sm:text-sm font-mono text-sky-400 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Tiểu sử (Bio)</label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Giới thiệu ngắn về bạn..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-base sm:text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          {tab === "storage" && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">
                  Thời gian tự hủy tin nhắn mặc định cho cuộc trò chuyện mới
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { val: 1, label: "24 giờ (1 ngày)" },
                    { val: 7, label: "7 ngày (1 tuần)" },
                    { val: 29, label: "29 ngày (Tối đa)" },
                  ].map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setRetentionDays(opt.val)}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-medium transition ${
                        retentionDays === opt.val
                          ? "bg-sky-600/20 border-sky-500 text-sky-300"
                          : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Ai được phép nhắn tin trước</label>
                  <select
                    value={whoMsg}
                    onChange={(e) => setWhoMsg(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
                  >
                    <option value="everyone">Mọi người</option>
                    <option value="contacts">Chỉ bạn bè đã kết bạn</option>
                    <option value="nobody">Không ai</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Ai được phép gọi thoại / video</label>
                  <select
                    value={whoCall}
                    onChange={(e) => setWhoCall(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
                  >
                    <option value="everyone">Mọi người</option>
                    <option value="contacts">Chỉ bạn bè đã kết bạn</option>
                    <option value="nobody">Không ai</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-200">Ẩn trạng thái Đang hoạt động (Online)</div>
                    <div className="text-[11px] text-slate-400">Người khác sẽ không thấy chấm xanh khi bạn mở ứng dụng</div>
                  </div>
                  <ToggleSwitch checked={hideOnline === 1} onChange={(v) => setHideOnline(v ? 1 : 0)} />
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <MapPin className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-sm font-medium text-slate-200">Chia sẻ vị trí GPS</div>
                      <div className="text-[11px] text-slate-400">Tắt để ẩn nút gửi tọa độ GPS trong khung nhắn tin</div>
                    </div>
                  </div>
                  <ToggleSwitch checked={gpsEnabled} onChange={handleToggleGps} />
                </div>
              </div>
            </div>
          )}

          {tab === "security" && (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-slate-950 border border-sky-500/30 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <BellRing className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-sm font-semibold text-white">Thông báo đẩy & Chuông cuộc gọi</div>
                      <div className="text-[11px] text-slate-400">Bật/tắt nhận thông báo trên thiết bị này</div>
                    </div>
                  </div>
                  <ToggleSwitch checked={pushEnabled} onChange={handleTogglePush} />
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-900">
                  <span className="text-[11px] text-slate-400">Kiểm tra chuông màn hình khóa:</span>
                  <button
                    type="button"
                    onClick={handleTestPush}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
                  >
                    Gửi thử thông báo
                  </button>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-sky-400" />
                    <span className="text-sm font-semibold text-white">Xác thực 2 lớp (TOTP 2FA)</span>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${user.two_fa_enabled ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>
                    {user.two_fa_enabled ? "Đang bật" : "Chưa bật"}
                  </span>
                </div>

                {!totpSecret ? (
                  <button
                    type="button"
                    onClick={handleSetup2FA}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
                  >
                    {user.two_fa_enabled ? "Tạo lại khóa bí mật 2FA mới" : "Thiết lập bảo mật 2FA"}
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs text-slate-400">Nhập khóa bí mật này vào Google Authenticator / Authy:</p>
                    <div className="p-2.5 rounded-lg bg-slate-900 font-mono text-xs text-amber-300 select-all break-all">
                      {totpSecret}
                    </div>
                    <div className="flex gap-2">
                      <input
                        maxLength={6}
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                        placeholder="Nhập mã 6 số"
                        className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono w-36"
                      />
                      <button
                        type="button"
                        onClick={handleEnable2FA}
                        className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white"
                      >
                        Kích hoạt
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-sky-400" />
                  <span className="text-sm font-semibold text-white">Mã PIN khóa màn hình ứng dụng (6 số)</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    maxLength={6}
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))}
                    placeholder="Nhập 6 số (để trống để tắt)"
                    className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono w-56"
                  />
                  <button
                    type="button"
                    onClick={handleSavePin}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
                  >
                    Lưu PIN
                  </button>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-sky-400" />
                    <span className="text-sm font-semibold text-white">Thiết bị đang đăng nhập ({devices.length})</span>
                  </div>
                  {devices.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(undefined, true)}
                      className="text-xs text-rose-400 hover:underline"
                    >
                      Đăng xuất tất cả thiết bị khác
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {devices.map((d) => (
                    <div key={d.id} className="flex items-center justify-between p-2.5 rounded-lg bg-slate-900 text-xs">
                      <div className="space-y-0.5">
                        <div>
                          <span className="font-medium text-slate-200">{d.device_name}</span>
                          {d.id === currentDeviceId && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px]">
                              Thiết bị này
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {((d as unknown as { ip_info?: string }).ip_info || "Vị trí đang cập nhật")} • Hoạt động:{" "}
                          {new Date((d.last_active || Date.now())).toLocaleString("vi-VN")}
                        </div>
                      </div>
                      {d.id !== currentDeviceId && (
                        <button
                          type="button"
                          onClick={() => handleRevoke(d.id, false)}
                          className="text-rose-400 hover:underline"
                        >
                          Thu hồi
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800/80 bg-slate-950/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5"><FileText className="w-3.5 h-3.5 text-sky-400" /> Quy định & Giới thiệu:</span>
          <div className="flex items-center gap-3 text-sky-400 font-medium">
            <button type="button" onClick={() => setLegalTab("privacy")} className="hover:underline">Chính sách bảo mật</button>
            <button type="button" onClick={() => setLegalTab("terms")} className="hover:underline">Điều khoản sử dụng</button>
            <button type="button" onClick={() => setLegalTab("tech")} className="hover:underline">Công nghệ</button>
          </div>
        </div>

        <div className="p-4 border-t border-slate-800 flex justify-end gap-2 bg-slate-950/50">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white">
            Đóng
          </button>
          <button
            onClick={handleSaveAll}
            disabled={saving}
            className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white"
          >
            {saving ? "Đang lưu..." : "Lưu thay đổi"}
          </button>
        </div>
      </div>
      {legalTab && <LegalModal initialTab={legalTab} onClose={() => setLegalTab(null)} />}
    </div>
  );
};
