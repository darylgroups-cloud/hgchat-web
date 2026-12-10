import React, { useState } from "react";
import { X, Shield, FileText, Cpu } from "lucide-react";

interface LegalModalProps {
  initialTab?: "privacy" | "terms" | "tech";
  onClose: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({ initialTab = "privacy", onClose }) => {
  const [tab, setTab] = useState<"privacy" | "terms" | "tech">(initialTab);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[88dvh]">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/logo.png" alt="HG CHAT" className="w-7 h-7 rounded-lg border border-sky-500/30 object-cover" />
            <h2 className="font-bold text-white text-sm sm:text-base">Pháp lý & Kiến trúc Bảo mật HG CHAT</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex border-b border-slate-800 bg-slate-950/60 px-3 gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab("privacy")}
            className={`py-2.5 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "privacy" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <Shield className="w-3.5 h-3.5" /> Chính sách bảo mật
          </button>
          <button
            type="button"
            onClick={() => setTab("terms")}
            className={`py-2.5 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "terms" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <FileText className="w-3.5 h-3.5" /> Điều khoản sử dụng
          </button>
          <button
            type="button"
            onClick={() => setTab("tech")}
            className={`py-2.5 px-3 text-xs font-semibold border-b-2 flex items-center gap-1.5 shrink-0 ${
              tab === "tech" ? "border-sky-500 text-sky-400" : "border-transparent text-slate-400"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" /> Công nghệ lõi
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3.5 text-xs text-slate-300 leading-relaxed flex-1">
          {tab === "privacy" && (
            <>
              <p className="text-slate-400">Cập nhật hiệu lực: 12/2026 • Áp dụng cho hệ thống HG CHAT (hgchat.darylgroups.workers.dev).</p>
              <div>
                <h3 className="font-bold text-white mb-1">1. Nguyên tắc Zero-Knowledge & Dữ liệu tối thiểu</h3>
                <p>HG CHAT áp dụng mã hóa đầu cuối (E2EE) ngay trên thiết bị người dùng trước khi truyền lên máy chủ. Hệ thống chỉ lưu trữ thông tin định danh tài khoản (Email/Google UID, tên hiển thị, @username), khóa công khai ECDH, danh sách bạn bè tự chọn và bản mã ciphertext. Quản trị viên và máy chủ không có khóa giải mã nội dung tin nhắn, tọa độ GPS hay tệp đính kèm.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Cơ chế tự hủy & Lưu trữ có thời hạn</h3>
                <p>Mọi tin nhắn, hình ảnh, bản ghi âm và tài liệu đính kèm (tối đa 500MB/tệp) đều tuân thủ chu kỳ tự hủy do người dùng thiết lập (1 ngày, 7 ngày hoặc tối đa 29 ngày). Khi hết hạn, hệ thống tự động xóa vĩnh viễn dữ liệu khỏi cơ sở dữ liệu D1 và kho lưu trữ R2.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Quyền kiểm soát của người dùng</h3>
                <p>HG CHAT không khai thác dữ liệu cho quảng cáo. Mỗi thiết bị lưu khóa riêng tư ECDH P-256 độc lập trong vùng bảo mật trình duyệt/Keystore (không thể trích xuất). Bạn có toàn quyền kiểm tra mã xác minh 60 số (Safety Number), thu hồi thiết bị lạ để tự động xoay khóa phòng, bật xác thực 2 lớp (TOTP 2FA) và đặt mã PIN khóa màn hình bất kỳ lúc nào.</p>
              </div>
            </>
          )}

          {tab === "terms" && (
            <>
              <p className="text-slate-400">Khi đăng ký hoặc sử dụng HG CHAT, bạn xác nhận đồng ý với các quy định vận hành sau:</p>
              <div>
                <h3 className="font-bold text-white mb-1">1. Phạm vi & Trách nhiệm nội dung</h3>
                <p>Người dùng tự chịu trách nhiệm về nội dung tin nhắn, cuộc gọi và tệp tin chia sẻ. Nghiêm cấm sử dụng HG CHAT để phát tán mã độc, lừa đảo, quấy rối, xâm phạm bí mật cá nhân hoặc vi phạm pháp luật hiện hành.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Trách nhiệm bảo quản khóa E2EE & Tài khoản</h3>
                <p>Do kiến trúc Zero-Knowledge Per-Device không lưu khóa riêng tư trên máy chủ, khóa phòng được trao đổi trực tiếp giữa các thiết bị đã xác thực của bạn và tự động xoay vòng (Key Rotation) khi có thiết bị bị thu hồi.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Chống làm phiền & Duy trì dịch vụ</h3>
                <p>Cơ chế kết bạn hai chiều và bộ lọc quyền nhắn tin/gọi điện giúp ngăn chặn tin nhắn rác. Hệ thống có quyền tạm khóa các tài khoản vi phạm điều khoản hoặc tấn công gây gián đoạn hạ tầng mạng.</p>
              </div>
            </>
          )}

          {tab === "tech" && (
            <>
              <div>
                <h3 className="font-bold text-white mb-1">1. Mã hóa đầu cuối Zero-Knowledge (Web Crypto API)</h3>
                <p>Sử dụng cặp khóa bất đối xứng ECDH P-256 kết hợp HKDF-SHA256 để trao đổi khóa phòng AES-GCM-256. Tin nhắn văn bản, tọa độ GPS và từng phân đoạn 6MB của tệp đính kèm (lên tới 500MB) được mã hóa ngay trên trình duyệt trước khi tải lên R2. Mỗi thiết bị sở hữu cặp khóa ECDH P-256 riêng không thể xuất (non-extractable) và đối chiếu toàn vẹn qua mã Safety Number 60 chữ số.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Giao thức truyền tải nhị phân hg-proto (Rust WASM)</h3>
                <p>Đóng gói khung dữ liệu thời gian thực qua WebSocket bằng mô-đun Rust biên dịch sang WebAssembly trên nền kết nối bảo mật TLS, giảm kích thước tiêu đề gói tin và tối ưu độ trễ trên mạng di động lẫn mạng nội bộ doanh nghiệp.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Hạ tầng Serverless Edge & WebRTC P2P</h3>
                <p>Vận hành trên Cloudflare Workers, Durable Objects, D1 SQLite và R2 Multipart Object Storage; cuộc gọi thoại và video truyền ngang hàng (P2P) qua WebRTC DTLS-SRTP kết hợp máy chủ STUN/TURN độ trễ thấp.</p>
              </div>
            </>
          )}
        </div>

        <div className="p-3.5 border-t border-slate-800 flex justify-end bg-slate-950/60">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white"
          >
            Đã hiểu
          </button>
        </div>
      </div>
    </div>
  );
};
