import React, { useEffect, useState } from "react";
import {
  X,
  User,
  Clock,
  Shield,
  Smartphone,
  KeyRound,
  Lock,
  Check,
  BellRing,
  MapPin,
  FileText,
  Sun,
  Moon,
  Layers,
  ShieldCheck,
  RefreshCw,
  Copy,
  Ban,
} from "lucide-react";
import { LegalModal } from "../../components/LegalModal";
import { BlockedUserItem, DeviceSession, UserProfile, UserSettings } from "../../types/chat";
import { apiFetch } from "../../lib/api";
import { isPushUserDisabled, sendTestPushNotification, subscribeWebPush, unsubscribeWebPush } from "../../lib/push";
import { backupRoomKeysToCloudVault, ensureIdentityKeyPair, fetchCloudKeyVaultStatus, generateRecoveryKey, resetAllRoomRatchetAndKeys, restoreRoomKeysFromCloudVault } from "../../lib/e2ee";
import { getDeviceId } from "../../lib/api";
import { getThemeMode, setThemeMode, ThemeMode } from "../../lib/theme";

interface SettingsModalProps {
  user: UserProfile;
  settings: UserSettings | null;
  devices: DeviceSession[];
  currentDeviceId: string;
  onClose: () => void;
  onRefresh: () => void;
  onReloadContacts?: () => void;
}

const ToggleSwitch: React.FC<{ checked: boolean; onChange: (val: boolean) => void }> = ({ checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`w-11 h-6 rounded-full transition-all duration-200 p-0.5 shrink-0 hg-press ${
      checked
        ? "bg-indigo-500 shadow-[0_0_12px_rgba(99,102,241,0.45)]"
        : "bg-white/[0.1] border border-white/[0.12]"
    }`}
  >
    <span
      className={`block w-5 h-5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out ${
        checked ? "translate-x-5" : "translate-x-0"
      }`}
    />
  </button>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  user,
  settings,
  devices,
  currentDeviceId,
  onClose,
  onRefresh,
  onReloadContacts,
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
  const [themeMode, setLocalThemeMode] = useState<ThemeMode>(() => getThemeMode());
  const [pushEnabled, setPushEnabled] = useState(
    () => !isPushUserDisabled() && typeof Notification !== "undefined" && Notification.permission === "granted"
  );
  const [e2eeHasCloudBackup, setE2eeHasCloudBackup] = useState(false);
  const [vaultHasBackup, setVaultHasBackup] = useState(false);
  const [vaultRoomCount, setVaultRoomCount] = useState(0);
  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);

  const [totpSecret, setTotpSecret] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [showDisable2FA, setShowDisable2FA] = useState(false);
  const [disable2faCode, setDisable2faCode] = useState("");
  const [twoFaBusy, setTwoFaBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [blockedUsers, setBlockedUsers] = useState<BlockedUserItem[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState(localStorage.getItem("rg_lock_pin") || "");
  const [notice, setNotice] = useState("");
  const [legalTab, setLegalTab] = useState<"privacy" | "terms" | "tech" | null>(null);
  const [saving, setSaving] = useState(false);

  const loadBlockedUsers = async () => {
    setLoadingBlocks(true);
    try {
      const res = await apiFetch<{ blocks?: BlockedUserItem[] }>("/api/safety/blocks");
      setBlockedUsers(Array.isArray(res.blocks) ? res.blocks : []);
    } catch {
      setBlockedUsers([]);
    } finally {
      setLoadingBlocks(false);
    }
  };

  useEffect(() => {
    ensureIdentityKeyPair().catch(() => {});
    apiFetch<{ bundle: { public_key?: string } | null }>("/api/e2ee/keys/me")
      .then((res) => {
        setE2eeHasCloudBackup(Boolean(res.bundle?.public_key));
      })
      .catch(() => {});
    fetchCloudKeyVaultStatus()
      .then((st) => {
        setVaultHasBackup(st.hasBackup);
        setVaultRoomCount(st.roomCount);
      })
      .catch(() => {});
    loadBlockedUsers().catch(() => {});
  }, []);

  const handleThemeChange = (mode: ThemeMode) => {
    setLocalThemeMode(mode);
    setThemeMode(mode);
    setNotice(
      mode === "carbon"
        ? "Đã chuyển sang giao diện Carbon"
        : mode === "light"
          ? "Đã chuyển sang giao diện Sáng (Văn phòng)"
          : "Đã chuyển sang giao diện Tối trơn"
    );
  };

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
    setTwoFaBusy(true);
    try {
      const res = await apiFetch<{ secret: string }>("/api/2fa/setup", { method: "POST" });
      setShowDisable2FA(false);
      setDisable2faCode("");
      setTotpSecret(res.secret);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi tạo khóa 2FA");
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleEnable2FA = async () => {
    if (totpCode.trim().length !== 6) {
      setNotice("Vui lòng nhập đủ 6 chữ số mã 2FA");
      return;
    }
    setTwoFaBusy(true);
    try {
      await apiFetch("/api/2fa/verify", {
        method: "POST",
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setTotpSecret("");
      setTotpCode("");
      setNotice("Đã kích hoạt bảo mật 2 lớp (2FA)");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Mã xác nhận 2FA sai");
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleDisable2FA = async () => {
    if (disable2faCode.trim().length !== 6) {
      setNotice("Vui lòng nhập đủ 6 chữ số OTP hiện tại để tắt 2FA");
      return;
    }
    setTwoFaBusy(true);
    try {
      await apiFetch("/api/2fa/disable", {
        method: "POST",
        body: JSON.stringify({ code: disable2faCode.trim() }),
      });
      setShowDisable2FA(false);
      setDisable2faCode("");
      setTotpSecret("");
      setNotice("Đã tắt bảo mật 2 lớp (2FA) trên tài khoản");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Không thể tắt 2FA (kiểm tra lại mã 6 số)");
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleRevoke = async (deviceId?: string, allOthers?: boolean, deviceName?: string) => {
    if (revokingId) return;
    const confirmMsg = allOthers
      ? "Đăng xuất và thu hồi toàn bộ các thiết bị khác ngay lập tức?"
      : `Thu hồi phiên thiết bị "${deviceName || deviceId}"? Thiết bị đó sẽ bị đăng xuất ngay.`;
    if (!window.confirm(confirmMsg)) return;
    const key = allOthers ? "__all__" : (deviceId || "__one__");
    setRevokingId(key);
    try {
      await apiFetch("/api/devices/revoke", {
        method: "POST",
        body: JSON.stringify({ device_id: deviceId, all_others: allOthers }),
      });
      setNotice(allOthers ? "Đã thu hồi toàn bộ thiết bị khác" : "Đã thu hồi phiên thiết bị");
      await Promise.resolve(onRefresh());
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Lỗi thu hồi thiết bị");
    } finally {
      setRevokingId(null);
    }
  };

  const handleUnblock = async (target: BlockedUserItem) => {
    if (unblockingId) return;
    setUnblockingId(target.user_id);
    try {
      await apiFetch("/api/safety/unblock", {
        method: "POST",
        body: JSON.stringify({ target_user_id: target.user_id }),
      });
      setBlockedUsers((prev) => prev.filter((u) => u.user_id !== target.user_id));
      setNotice(`Đã bỏ chặn ${target.display_name || target.username || "người dùng"}`);
      onRefresh();
      onReloadContacts?.();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Không thể bỏ chặn người dùng này");
    } finally {
      setUnblockingId(null);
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
    <div
      className="fixed inset-0 z-40 bg-black/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 animate-hg-fade"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-3xl hg-modal-surface overflow-hidden flex flex-col max-h-[90vh] animate-hg-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src="/logo.png"
              alt="HG CHAT"
              className="w-8 h-8 rounded-xl border border-indigo-400/30 object-cover shadow-sm"
            />
            <div>
              <h2 className="font-bold hg-text-main text-base leading-tight">Cài đặt HG CHAT</h2>
              <p className="text-[11px] hg-text-muted">Tùy chỉnh tài khoản, giao diện & khóa bảo mật đầu cuối</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hg-btn-secondary flex items-center justify-center"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Tab Bar */}
        <div className="px-5 pt-3.5 pb-1">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl hg-segmented">
            <button
              type="button"
              onClick={() => setTab("profile")}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hg-press ${
                tab === "profile" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
              }`}
            >
              <User className="w-3.5 h-3.5" />
              <span>Hồ sơ & Danh tính</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("storage")}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hg-press ${
                tab === "storage" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Giao diện & Lưu trữ</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("security")}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hg-press ${
                tab === "security" ? "hg-tab-active" : "hg-text-muted hover:hg-text-main"
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Khóa E2EE & Bảo mật</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {notice && (
            <div className="px-3.5 py-2.5 rounded-2xl bg-indigo-500/12 border border-indigo-400/30 text-indigo-300 text-xs flex items-center gap-2 animate-hg-fade">
              <Check className="w-4 h-4 shrink-0 text-indigo-400" />
              <span>{notice}</span>
            </div>
          )}

          {tab === "profile" && (
            <div className="space-y-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1">
                Thông tin hiển thị công khai
              </div>
              <div className="rounded-2xl hg-group-card p-4 space-y-4">
                <div>
                  <label className="block text-xs font-medium hg-text-sub mb-1.5">Tên hiển thị</label>
                  <input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl hg-input text-base sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium hg-text-sub mb-1.5">Username định danh (@username)</label>
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl hg-input text-base sm:text-sm font-mono text-indigo-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium hg-text-sub mb-1.5">Tiểu sử (Bio)</label>
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Giới thiệu ngắn về bạn..."
                    className="w-full px-3.5 py-2.5 rounded-xl hg-input text-base sm:text-sm resize-none"
                  />
                </div>
              </div>
            </div>
          )}

          {tab === "storage" && (
            <div className="space-y-5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1 mb-2">
                  Giao diện & Tự hủy tin nhắn
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  <div className="p-4 space-y-2.5">
                    <div className="text-xs font-medium hg-text-main">Chế độ giao diện hiển thị</div>
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => handleThemeChange("carbon")}
                        className={`py-2.5 px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition hg-press ${
                          themeMode === "carbon"
                            ? "bg-white/[0.15] border-white/45 text-white shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.55)]"
                            : "hg-btn-secondary"
                        }`}
                      >
                        <Layers className="w-4 h-4 shrink-0" /> Carbon
                      </button>
                      <button
                        type="button"
                        onClick={() => handleThemeChange("dark")}
                        className={`py-2.5 px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition hg-press ${
                          themeMode === "dark"
                            ? "bg-indigo-500/15 border-indigo-400/50 text-indigo-300"
                            : "hg-btn-secondary"
                        }`}
                      >
                        <Moon className="w-4 h-4 shrink-0" /> Tối trơn
                      </button>
                      <button
                        type="button"
                        onClick={() => handleThemeChange("light")}
                        className={`py-2.5 px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition hg-press ${
                          themeMode === "light"
                            ? "bg-indigo-500/15 border-indigo-500 text-indigo-600"
                            : "hg-btn-secondary"
                        }`}
                      >
                        <Sun className="w-4 h-4 shrink-0" /> Sáng
                      </button>
                    </div>
                  </div>

                  <div className="p-4 space-y-2.5">
                    <div className="text-xs font-medium hg-text-main">
                      Thời gian tự hủy mặc định cho cuộc trò chuyện mới
                    </div>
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
                          className={`py-2 px-3 rounded-xl border text-xs font-medium transition hg-press ${
                            retentionDays === opt.val
                              ? "bg-indigo-500/15 border-indigo-400/50 text-indigo-300"
                              : "hg-btn-secondary"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1 mb-2">
                  Quyền riêng tư & Tiện ích
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs hg-text-muted mb-1.5">Ai được phép nhắn tin trước</label>
                      <select
                        value={whoMsg}
                        onChange={(e) => setWhoMsg(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl hg-input text-xs font-medium"
                      >
                        <option value="everyone">Mọi người</option>
                        <option value="contacts">Chỉ bạn bè đã kết bạn</option>
                        <option value="nobody">Không ai</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs hg-text-muted mb-1.5">Ai được phép gọi thoại / video</label>
                      <select
                        value={whoCall}
                        onChange={(e) => setWhoCall(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl hg-input text-xs font-medium"
                      >
                        <option value="everyone">Mọi người</option>
                        <option value="contacts">Chỉ bạn bè đã kết bạn</option>
                        <option value="nobody">Không ai</option>
                      </select>
                    </div>
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium hg-text-main">Ẩn trạng thái Đang hoạt động (Online)</div>
                      <div className="text-[11px] hg-text-muted mt-0.5">
                        Người khác sẽ không thấy chấm xanh khi bạn mở ứng dụng
                      </div>
                    </div>
                    <ToggleSwitch checked={hideOnline === 1} onChange={(v) => setHideOnline(v ? 1 : 0)} />
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-xl bg-sky-500/12 border border-sky-400/20 flex items-center justify-center shrink-0 mt-0.5">
                        <MapPin className="w-4 h-4 text-sky-400" />
                      </div>
                      <div>
                        <div className="text-sm font-medium hg-text-main">Chia sẻ vị trí GPS</div>
                        <div className="text-[11px] hg-text-muted mt-0.5">
                          Tắt để ẩn nút gửi tọa độ GPS trong khung nhắn tin
                        </div>
                      </div>
                    </div>
                    <ToggleSwitch checked={gpsEnabled} onChange={handleToggleGps} />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "security" && (
            <div className="space-y-5">
              {/* Nhóm 1: Mã hóa đầu cuối */}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1 mb-2">
                  Mã hóa đầu cuối & Thông báo thiết bị
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  <div className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="w-8 h-8 rounded-xl bg-emerald-500/12 border border-emerald-400/25 flex items-center justify-center shrink-0 mt-0.5">
                          <ShieldCheck className="w-4 h-4 text-emerald-400" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold hg-text-main">
                            Mã hóa đầu cuối đa thiết bị (Per-Device E2EE)
                          </div>
                          <div className="text-[11px] hg-text-muted mt-0.5 leading-relaxed">
                            Khóa riêng tư ECDH P-256 được khóa cứng trong trình duyệt này (không thể xuất ra ngoài) và tự động đồng bộ khóa phòng sang ứng dụng Android.
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] font-medium px-2.5 py-1 rounded-full shrink-0 bg-emerald-500/15 border border-emerald-400/25 text-emerald-300">
                        {e2eeHasCloudBackup ? "Đã xác thực" : "Đang đồng bộ..."}
                      </span>
                    </div>
                    <div className="pl-11 flex flex-wrap items-center justify-between gap-2 text-[11px] hg-text-muted">
                      <span>Mã định danh thiết bị này:</span>
                      <code className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-emerald-300 font-mono">
                        {getDeviceId()}
                      </code>
                    </div>
                    <div className="pl-11 pt-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] hg-text-muted">
                        Gặp lỗi giải mã tin nhắn? Làm mới cache khóa phiên:
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          setNotice("Đang xóa cache khóa phiên & đồng bộ lại E2EE...");
                          await resetAllRoomRatchetAndKeys();
                          await ensureIdentityKeyPair().catch(() => {});
                          window.dispatchEvent(new Event("hg_e2ee_keys_updated"));
                          setNotice("Đã đồng bộ lại khóa E2EE! Các phòng chat sẽ tự giải mã lại.");
                        }}
                        className="h-8 px-3 rounded-lg hg-btn-secondary text-xs font-medium text-emerald-300 inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Đồng bộ lại khóa E2EE</span>
                      </button>
                    </div>

                    <div className="pl-11 pt-3 border-t border-white/[0.06] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold hg-text-main flex items-center gap-1.5">
                          <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Sao lưu & Khôi phục tin cũ (Cloud Key Vault)</span>
                        </div>
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-emerald-300">
                          {vaultHasBackup ? `Đã sao lưu (${vaultRoomCount} khóa phòng)` : "Chưa sao lưu"}
                        </span>
                      </div>
                      <p className="text-[11px] hg-text-muted leading-relaxed">
                        Mã hóa bộ khóa phòng bằng mã <code className="text-emerald-300">HGK1-</code> (Zero-Knowledge). Đổi máy, thoát tài khoản hoặc cài lại chỉ cần nhập lại mã này để đọc ngay tin nhắn cũ.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={vaultPassphrase}
                          onChange={(e) => setVaultPassphrase(e.target.value)}
                          placeholder="Nhập mã HGK1-... hoặc mật khẩu (tối thiểu 12 ký tự)"
                          className="flex-1 min-w-[200px] h-9 px-3 rounded-xl bg-black/25 border border-white/[0.1] text-xs font-mono hg-text-main outline-none focus:border-emerald-400/50"
                        />
                        <button
                          type="button"
                          onClick={() => setVaultPassphrase(generateRecoveryKey())}
                          className="h-9 px-3 rounded-xl hg-btn-secondary text-xs font-medium text-emerald-300"
                        >
                          Tạo mã HGK1-
                        </button>
                        {vaultPassphrase.trim() && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(vaultPassphrase.trim()).catch(() => {});
                              setNotice("Đã sao chép mã khôi phục HGK1- vào bộ nhớ tạm. Hãy cất giữ nơi an toàn!");
                            }}
                            className="h-9 px-2.5 rounded-xl hg-btn-secondary text-xs font-medium hg-text-main inline-flex items-center gap-1"
                            title="Sao chép mã khôi phục"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={vaultBusy}
                          onClick={async () => {
                            if (vaultPassphrase.trim().length < 12) {
                              setNotice("Vui lòng nhập hoặc tạo mã HGK1- dài tối thiểu 12 ký tự.");
                              return;
                            }
                            setVaultBusy(true);
                            setNotice("Đang mã hóa và sao lưu khóa phòng lên Cloud Key Vault...");
                            try {
                              const res = await backupRoomKeysToCloudVault(vaultPassphrase);
                              setVaultHasBackup(true);
                              setVaultRoomCount(res.roomCount);
                              setNotice(`Đã sao lưu an toàn ${res.roomCount} khóa phòng lên đám mây! Hãy lưu kỹ mã HGK1-.`);
                            } catch (err) {
                              setNotice(err instanceof Error ? err.message : "Không thể sao lưu khóa E2EE.");
                            } finally {
                              setVaultBusy(false);
                            }
                          }}
                          className="h-8 px-3 rounded-lg bg-emerald-500/20 border border-emerald-400/35 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50"
                        >
                          Sao lưu khóa lên đám mây
                        </button>
                        <button
                          type="button"
                          disabled={vaultBusy}
                          onClick={async () => {
                            if (vaultPassphrase.trim().length < 12) {
                              setNotice("Vui lòng nhập đúng mã HGK1- hoặc mật khẩu khôi phục đã lưu.");
                              return;
                            }
                            setVaultBusy(true);
                            setNotice("Đang giải mã Cloud Key Vault và khôi phục lịch sử tin nhắn...");
                            try {
                              const res = await restoreRoomKeysFromCloudVault(vaultPassphrase);
                              window.dispatchEvent(new Event("hg_e2ee_keys_updated"));
                              onRefresh();
                              setNotice(`Đã khôi phục thành công ${res.restoredCount} khóa phòng! Các tin nhắn cũ sẽ tự giải mã ngay.`);
                            } catch (err) {
                              setNotice(err instanceof Error ? err.message : "Không thể khôi phục khóa E2EE.");
                            } finally {
                              setVaultBusy(false);
                            }
                          }}
                          className="h-8 px-3 rounded-lg hg-btn-secondary text-xs font-medium text-sky-300 disabled:opacity-50"
                        >
                          Khôi phục tin cũ
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-xl bg-indigo-500/12 border border-indigo-400/25 flex items-center justify-center shrink-0 mt-0.5">
                        <BellRing className="w-4 h-4 text-indigo-400" />
                      </div>
                      <div>
                        <div className="text-sm font-medium hg-text-main">Thông báo đẩy & Chuông cuộc gọi</div>
                        <div className="text-[11px] hg-text-muted mt-0.5">
                          Bật/tắt nhận thông báo và kiểm tra chuông màn hình khóa
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleTestPush}
                        className="h-8 px-3 rounded-lg hg-btn-secondary text-xs font-medium"
                      >
                        Gửi thử chuông
                      </button>
                      <ToggleSwitch checked={pushEnabled} onChange={handleTogglePush} />
                    </div>
                  </div>
                </div>
              </div>

              {/* Nhóm 2: Bảo mật tài khoản */}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted px-1 mb-2">
                  Xác thực & Khóa ứng dụng
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  {/* TOTP 2FA */}
                  <div className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl bg-amber-500/12 border border-amber-400/25 flex items-center justify-center shrink-0">
                          <KeyRound className="w-4 h-4 text-amber-400" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium hg-text-main">Xác thực 2 lớp (TOTP 2FA)</span>
                            <span
                              className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
                                user.two_fa_enabled
                                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/25"
                                  : "bg-white/[0.06] hg-text-muted"
                              }`}
                            >
                              {user.two_fa_enabled ? "Đang bật" : "Chưa bật"}
                            </span>
                          </div>
                          <div className="text-[11px] hg-text-muted mt-0.5">
                            Bảo vệ tài khoản bằng mã OTP 6 số khi đăng nhập mới
                          </div>
                        </div>
                      </div>

                      {!totpSecret && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={twoFaBusy}
                            onClick={handleSetup2FA}
                            className="h-8 px-3 rounded-lg hg-btn-secondary text-xs font-medium disabled:opacity-50"
                          >
                            {user.two_fa_enabled ? "Tạo lại khóa" : "Thiết lập 2FA"}
                          </button>
                          {Boolean(user.two_fa_enabled) && (
                            <button
                              type="button"
                              disabled={twoFaBusy}
                              onClick={() => {
                                setShowDisable2FA((v) => !v);
                                setDisable2faCode("");
                              }}
                              className="h-8 px-3 rounded-lg text-xs font-medium text-rose-400 border border-rose-400/25 hover:bg-rose-500/10 transition disabled:opacity-50"
                            >
                              {showDisable2FA ? "Hủy" : "Tắt 2FA"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {totpSecret && (
                      <div className="pl-11 space-y-2.5">
                        <p className="text-xs hg-text-muted">Nhập khóa bí mật này vào Google Authenticator / Authy:</p>
                        <div className="p-2.5 rounded-xl hg-input font-mono text-xs text-amber-300 select-all break-all">
                          {totpSecret}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <input
                            maxLength={6}
                            value={totpCode}
                            onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                            placeholder="Mã 6 số"
                            className="h-9 px-3 rounded-xl hg-input text-xs font-mono w-32"
                          />
                          <button
                            type="button"
                            disabled={twoFaBusy}
                            onClick={handleEnable2FA}
                            className="h-9 px-4 rounded-xl hg-btn-primary text-xs font-semibold disabled:opacity-50"
                          >
                            Kích hoạt
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTotpSecret("");
                              setTotpCode("");
                            }}
                            className="h-9 px-3 rounded-xl hg-btn-secondary text-xs font-medium"
                          >
                            Hủy
                          </button>
                        </div>
                      </div>
                    )}

                    {showDisable2FA && Boolean(user.two_fa_enabled) && !totpSecret && (
                      <div className="pl-11 space-y-2.5 pt-1 border-t border-white/[0.06]">
                        <p className="text-xs hg-text-muted">
                          Nhập mã OTP 6 số hiện tại từ ứng dụng xác thực để tắt bảo mật 2 lớp:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <input
                            maxLength={6}
                            value={disable2faCode}
                            onChange={(e) => setDisable2faCode(e.target.value.replace(/\D/g, ""))}
                            placeholder="Mã 6 số"
                            className="h-9 px-3 rounded-xl hg-input text-xs font-mono w-32"
                          />
                          <button
                            type="button"
                            disabled={twoFaBusy}
                            onClick={handleDisable2FA}
                            className="h-9 px-4 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/30 text-xs font-semibold disabled:opacity-50"
                          >
                            {twoFaBusy ? "Đang tắt..." : "Xác nhận tắt 2FA"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* PIN khóa màn hình */}
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-xl bg-sky-500/12 border border-sky-400/25 flex items-center justify-center shrink-0">
                        <Lock className="w-4 h-4 text-sky-400" />
                      </div>
                      <div>
                        <div className="text-sm font-medium hg-text-main">Mã PIN khóa màn hình (6 số)</div>
                        <div className="text-[11px] hg-text-muted mt-0.5">Để trống và bấm Lưu để tắt khóa PIN</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pl-11 sm:pl-0">
                      <input
                        type="password"
                        maxLength={6}
                        value={pinInput}
                        onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))}
                        placeholder="••••••"
                        className="h-8 px-3 rounded-lg hg-input text-xs font-mono w-28 text-center tracking-widest"
                      />
                      <button
                        type="button"
                        onClick={handleSavePin}
                        className="h-8 px-3.5 rounded-lg hg-btn-secondary text-xs font-medium shrink-0"
                      >
                        Lưu PIN
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Nhóm 3: Thiết bị đang đăng nhập */}
              <div>
                <div className="flex items-center justify-between px-1 mb-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5" /> Thiết bị đang đăng nhập ({devices.length})
                  </span>
                  {devices.length > 1 && (
                    <button
                      type="button"
                      disabled={revokingId !== null}
                      onClick={() => handleRevoke(undefined, true)}
                      className="text-[11px] font-medium text-rose-400 hover:underline disabled:opacity-50"
                    >
                      {revokingId === "__all__" ? "Đang đăng xuất..." : "Đăng xuất tất cả thiết bị khác"}
                    </button>
                  )}
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  {devices.map((d) => {
                    const isCurrent = d.id === currentDeviceId || (d.raw_device_id && d.raw_device_id === getDeviceId());
                    const isRevokingThis = revokingId === d.id || revokingId === "__all__";
                    return (
                      <div key={d.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium hg-text-main truncate">{d.device_name}</span>
                            {isCurrent && (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/25 text-emerald-300 text-[10px] font-medium shrink-0">
                                Thiết bị này
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] hg-text-muted truncate">
                            {(d.ip_info || "Vị trí đang cập nhật")} • Hoạt động:{" "}
                            {new Date(d.last_active || Date.now()).toLocaleString("vi-VN")}
                          </div>
                        </div>
                        {!isCurrent && (
                          <button
                            type="button"
                            disabled={revokingId !== null}
                            onClick={() => handleRevoke(d.id, false, d.device_name)}
                            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-rose-400 hover:bg-rose-500/10 transition shrink-0 disabled:opacity-50"
                          >
                            {isRevokingThis ? "Đang thu hồi..." : "Thu hồi"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Nhóm 4: Người dùng đã chặn */}
              <div>
                <div className="flex items-center justify-between px-1 mb-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider hg-text-muted flex items-center gap-1.5">
                    <Ban className="w-3.5 h-3.5 text-rose-400" /> Người dùng đã chặn ({blockedUsers.length})
                  </span>
                  <button
                    type="button"
                    disabled={loadingBlocks}
                    onClick={() => loadBlockedUsers().catch(() => {})}
                    className="text-[11px] font-medium text-indigo-400 hover:underline disabled:opacity-50"
                  >
                    {loadingBlocks ? "Đang tải..." : "Làm mới"}
                  </button>
                </div>
                <div className="rounded-2xl hg-group-card hg-group-divider overflow-hidden">
                  {blockedUsers.length === 0 ? (
                    <div className="px-4 py-3.5 text-xs hg-text-muted">
                      {loadingBlocks ? "Đang tải danh sách đã chặn..." : "Bạn chưa chặn người dùng nào."}
                    </div>
                  ) : (
                    blockedUsers.map((b) => (
                      <div key={b.user_id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium hg-text-main truncate">{b.display_name || "Người dùng"}</div>
                          <div className="text-[11px] hg-text-muted truncate">
                            {b.username || b.user_id} • Chặn lúc {new Date(b.created_at || Date.now()).toLocaleString("vi-VN")}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={unblockingId !== null}
                          onClick={() => handleUnblock(b)}
                          className="h-7 px-3 rounded-lg hg-btn-secondary text-[11px] font-medium text-emerald-300 shrink-0 disabled:opacity-50"
                        >
                          {unblockingId === b.user_id ? "Đang bỏ chặn..." : "Bỏ chặn"}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Legal + Actions */}
        <div className="px-5 py-3.5 border-t border-white/[0.07] hg-glass-bar flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-[11px] hg-text-muted">
            <span className="flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-indigo-400" /> Quy định:
            </span>
            <button type="button" onClick={() => setLegalTab("privacy")} className="text-indigo-400 hover:underline font-medium">
              Chính sách bảo mật
            </button>
            <button type="button" onClick={() => setLegalTab("terms")} className="text-indigo-400 hover:underline font-medium">
              Điều khoản
            </button>
            <button type="button" onClick={() => setLegalTab("tech")} className="text-indigo-400 hover:underline font-medium">
              Công nghệ
            </button>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl hg-btn-secondary text-xs font-medium"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleSaveAll}
              disabled={saving}
              className="h-9 px-5 rounded-xl hg-btn-primary text-xs font-semibold disabled:opacity-60"
            >
              {saving ? "Đang lưu..." : "Lưu thay đổi"}
            </button>
          </div>
        </div>
      </div>
      {legalTab && <LegalModal initialTab={legalTab} onClose={() => setLegalTab(null)} />}
    </div>
  );
};
