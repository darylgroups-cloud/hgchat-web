// HG CHAT Security Guard - Zero-Trust Link & Malware Upload Filter

const DANGEROUS_SCHEMES = /^(javascript|data|vbscript|file|about|blob|intent|ms-appx|filesystem):/i;
const RAW_IP_HOST = /^(https?:\/\/)?(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/|$)/i;
const IPV6_HOST = /^(https?:\/\/)?\[[0-9a-f:]+\]/i;
const INVISIBLE_UNICODE = /[\u200B-\u200D\u2060\uFEFF]/;
const EXECUTABLE_URL_EXT = /\.(exe|msi|bat|cmd|scr|pif|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|apk|ipa|deb|rpm|dmg|pkg|sh|bash|bin|elf|dll|sys|drv|iso|img|vhd|vhdx|lnk|hta|chm|reg|jar)(\?|#|$)/i;

const ALLOWED_EXT_MIME: Record<string, string[]> = {
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  gif: ["image/gif"],
  heic: ["image/heic", "image/heif"],
  heif: ["image/heif", "image/heic"],
  avif: ["image/avif"],
  mp3: ["audio/mpeg", "audio/mp3"],
  m4a: ["audio/mp4", "audio/x-m4a"],
  aac: ["audio/aac"],
  ogg: ["audio/ogg", "video/ogg"],
  opus: ["audio/opus", "audio/ogg"],
  wav: ["audio/wav", "audio/x-wav"],
  flac: ["audio/flac"],
  webm: ["video/webm", "audio/webm"],
  mp4: ["video/mp4"],
  mov: ["video/quicktime"],
  mkv: ["video/x-matroska"],
  m4v: ["video/x-m4v", "video/mp4"],
  pdf: ["application/pdf"],
  txt: ["text/plain"],
  csv: ["text/csv", "text/plain"],
  doc: ["application/msword"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  xls: ["application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ppt: ["application/vnd.ms-powerpoint"],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  zip: ["application/zip", "application/x-zip-compressed"],
  rar: ["application/vnd.rar", "application/x-rar-compressed"],
  "7z": ["application/x-7z-compressed"],
};

const BLOCKED_MULTI_EXT = /(^|\.)(exe|msi|bat|cmd|scr|vbs|ps1|sh|apk|html|htm|svg|xhtml|xml|js|mjs|php|jsp|jar|dll|iso|lnk|hta|chm|reg)(\.|$)/i;

export function validateSafeUploadFile(fileName: string, mimeType: string): { ok: boolean; reason?: string } {
  const clean = fileName.trim();
  if (!clean || clean.length > 180) {
    return { ok: false, reason: "Tên tệp không hợp lệ hoặc quá dài." };
  }
  if (INVISIBLE_UNICODE.test(clean) || clean.includes("..") || clean.includes("/") || clean.includes("\\")) {
    return { ok: false, reason: "Tên tệp chứa ký tự điều hướng hoặc ký tự ẩn bị cấm." };
  }
  const parts = clean.toLowerCase().split(".");
  if (parts.length < 2) {
    return { ok: false, reason: "Tệp bắt buộc phải có phần mở rộng hợp lệ." };
  }
  const ext = parts[parts.length - 1];
  const allowedMimes = ALLOWED_EXT_MIME[ext];
  if (!allowedMimes) {
    return { ok: false, reason: `Định dạng .${ext} bị chặn theo chính sách bảo mật (không cho phép file thực thi, HTML, SVG).` };
  }
  // Chặn tấn công đuôi kép (vd: hoadon.pdf.exe hoặc anh.jpg.html)
  for (let i = 1; i < parts.length - 1; i++) {
    if (BLOCKED_MULTI_EXT.test(parts[i])) {
      return { ok: false, reason: "Phát hiện tệp giả mạo phần mở rộng kép nguy hiểm." };
    }
  }
  const normMime = (mimeType || "").toLowerCase().split(";")[0].trim();
  if (normMime && normMime !== "application/octet-stream" && !allowedMimes.includes(normMime)) {
    return { ok: false, reason: `Loại nội dung (${normMime}) không khớp với đuôi tệp .${ext}.` };
  }
  return { ok: true };
}

export function inspectTextForMaliciousLinks(text: string): { ok: boolean; reason?: string } {
  if (!text) return { ok: true };
  if (INVISIBLE_UNICODE.test(text)) {
    return { ok: false, reason: "Tin nhắn chứa ký tự Unicode tàng hình thường dùng để ngụy trang mã độc." };
  }
  if (DANGEROUS_SCHEMES.test(text.trim())) {
    return { ok: false, reason: "Giao thức liên kết không an toàn (javascript/data/file/intent) bị chặn." };
  }

  const urlRegex = /((?:https?:\/\/|www\.)[^\s<>"'()]+)/gi;
  const matches = text.match(urlRegex) || [];
  for (const rawUrl of matches) {
    const normalized = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
    if (RAW_IP_HOST.test(normalized) || IPV6_HOST.test(normalized)) {
      return { ok: false, reason: "Chặn liên kết trỏ trực tiếp tới địa chỉ IP trần (nguy cơ lừa đảo/C2)." };
    }
    if (EXECUTABLE_URL_EXT.test(normalized)) {
      return { ok: false, reason: "Chặn liên kết tải trực tiếp tệp thực thi/cài đặt (.exe, .apk, .bat, .scr...)." };
    }
    try {
      const u = new URL(normalized);
      if (u.username || u.password || rawUrl.includes("@")) {
        return { ok: false, reason: "Chặn liên kết chứa ký tự '@' giả mạo tên miền (URL Credential Spoofing)." };
      }
      if (u.hostname.toLowerCase().includes("xn--")) {
        return { ok: false, reason: "Chặn tên miền quốc tế hóa Punycode (xn--) có nguy cơ giả mạo thương hiệu." };
      }
    } catch {
      return { ok: false, reason: "Cấu trúc liên kết trong tin nhắn không hợp lệ." };
    }
  }
  return { ok: true };
}
