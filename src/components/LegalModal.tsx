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
            <h2 className="font-bold text-white text-sm sm:text-base">Pháp lý & Công nghệ HG CHAT</h2>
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
              <p className="text-slate-400">Cập nhật hiệu lực: 11/2026 • Áp dụng cho hệ thống HG CHAT (hgchat.darylgroups.workers.dev).</p>
              <div>
                <h3 className="font-bold text-white mb-1">1. Dữ liệu thu thập tối thiểu</h3>
                <p>HG CHAT chỉ lưu trữ thông tin định danh tài khoản (Email/Google UID, tên hiển thị, @username), danh sách bạn bè tự chọn và khóa đăng ký nhận thông báo đẩy của thiết bị. Ứng dụng không thu thập danh bạ điện thoại cá nhân và không theo dõi vị trí nền.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Cơ chế tự hủy & Lưu trữ có thời hạn</h3>
                <p>Mọi tin nhắn, hình ảnh, tệp ghi âm và tài liệu đính kèm đều tuân thủ chu kỳ tự hủy do người dùng chọn (1 ngày, 7 ngày hoặc tối đa 29 ngày). Khi hết hạn, hệ thống tự động xóa vĩnh viễn dữ liệu khỏi cơ sở dữ liệu và kho lưu trữ đám mây.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Quyền kiểm soát của người dùng</h3>
                <p>Chúng tôi không bán, chia sẻ hay khai thác dữ liệu người dùng cho quảng cáo. Bạn có toàn quyền xóa cuộc trò chuyện, thu hồi phiên đăng nhập trên thiết bị lạ, bật xác thực 2 lớp (2FA), tắt chia sẻ GPS hoặc tắt thông báo bất kỳ lúc nào trong mục Cài đặt.</p>
              </div>
            </>
          )}

          {tab === "terms" && (
            <>
              <p className="text-slate-400">Khi đăng ký hoặc đăng nhập HG CHAT, bạn xác nhận đồng ý với các quy định tiêu chuẩn sau:</p>
              <div>
                <h3 className="font-bold text-white mb-1">1. Phạm vi & Trách nhiệm sử dụng</h3>
                <p>Người dùng tự chịu trách nhiệm về nội dung tin nhắn, cuộc gọi và tệp tin chia sẻ trên nền tảng. Nghiêm cấm sử dụng HG CHAT để phát tán mã độc, lừa đảo, quấy rối, xâm phạm quyền riêng tư hoặc truyền bá nội dung vi phạm pháp luật hiện hành.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Bảo vệ chống làm phiền & An toàn tài khoản</h3>
                <p>Tính năng kết bạn hai chiều và bộ lọc quyền nhắn tin/gọi điện giúp bảo vệ người dùng khỏi tin nhắn rác. Bạn có trách nhiệm bảo mật mật khẩu, mã PIN khóa ứng dụng và khóa xác thực 2FA của mình.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Duy trì dịch vụ</h3>
                <p>HG CHAT giữ nguyên chất lượng gốc của hình ảnh/tệp tin trong suốt thời hạn lưu trữ đã thiết lập. Hệ thống có quyền tạm khóa các tài khoản vi phạm điều khoản hoặc gây ảnh hưởng đến an toàn hạ tầng mạng.</p>
              </div>
            </>
          )}

          {tab === "tech" && (
            <>
              <div>
                <h3 className="font-bold text-white mb-1">1. Giao thức nhị phân độc quyền hg-proto v1 (Rust WASM)</h3>
                <p>Thay thế văn bản JSON truyền thống bằng khung gói tin nhị phân 27 byte siêu nhẹ biên dịch từ ngôn ngữ Rust sang WebAssembly, giúp gửi nhận tức thì và tiết kiệm 60%–80% dung lượng mạng di động 4G/5G.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">2. Mã hóa phiên X25519 & ChaCha20-Poly1305 AEAD</h3>
                <p>Mỗi phiên kết nối tự động trao đổi khóa bất đối xứng X25519 và mã hóa luồng bằng thuật toán ChaCha20-Poly1305 kèm cửa sổ trượt 64 gói chống phát lại và giả mạo dữ liệu.</p>
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">3. Hạ tầng Serverless Edge & WebRTC P2P</h3>
                <p>Vận hành trên mạng biên toàn cầu Cloudflare Workers, Durable Objects, D1 SQLite và R2 Object Storage; gọi thoại và video truyền trực tiếp ngang hàng (P2P) qua hạ tầng STUN/TURN độ trễ thấp.</p>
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
