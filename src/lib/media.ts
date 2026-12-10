import { apiFetch } from "./api";
import {
  decryptFileBuffer,
  E2EE_FILE_PREFIX,
  E2EE_FILE_PREFIX_V2,
  encryptFileForChat,
  parseEncryptedFileEnvelope,
} from "./e2ee";

const viewCache = new Map<
  string,
  { url: string; fileName: string; mimeType: string; sizeBytes: number; exp: number; isBlob?: boolean }
>();
const SINGLE_PUT_MAX_BYTES = 25 * 1024 * 1024;
const MULTIPART_MAX_BYTES = 500 * 1024 * 1024;
const PARALLEL_STREAMS = 3;
const SIGN_BATCH_SIZE = 8;
const RESUME_TTL_MS = 20 * 60 * 60 * 1000;

interface SavedMultipartState {
  uploadId: string;
  mediaKey: string;
  partSize: number;
  totalParts: number;
  completedParts: Record<string, string>;
  updatedAt: number;
}

function getResumeStorageKey(chatId: string, file: File | Blob, fileName: string): string {
  const lastMod = file instanceof File ? file.lastModified : 0;
  return `hg_mpu_${chatId}_${fileName}_${file.size}_${lastMod}`;
}

function loadSavedMultipart(key: string): SavedMultipartState | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedMultipartState;
    if (!parsed?.uploadId || !parsed?.mediaKey || !parsed?.partSize || !parsed?.totalParts) return null;
    if (Date.now() - (parsed.updatedAt || 0) > RESUME_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveMultipartState(key: string, state: SavedMultipartState): void {
  try {
    localStorage.setItem(key, JSON.stringify({ ...state, updatedAt: Date.now() }));
  } catch {}
}

function clearMultipartState(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {}
}

function inferMsgType(mime: string): "image" | "audio" | "video" | "file" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

function putChunkWithXhr(
  url: string,
  chunk: Blob,
  contentType: string | null,
  onLoaded: (loadedBytes: number) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    if (contentType) {
      xhr.setRequestHeader("Content-Type", contentType);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onLoaded(ev.loaded);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag") || xhr.getResponseHeader("etag") || "";
        resolve(etag);
      } else {
        reject(new Error(`Tải phân đoạn lên R2 thất bại (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Mất kết nối mạng khi đang tải tệp lên"));
    xhr.onabort = () => reject(new Error("Đã hủy tải tệp lên"));
    xhr.send(chunk);
  });
}

export async function uploadPrivateMedia(
  chatId: string,
  file: File | Blob,
  explicitName?: string,
  onProgress?: (percent: number) => void,
  explicitMime?: string,
  memberUserIds?: string[]
): Promise<{
  mediaKey: string;
  fileName: string;
  msgType: "image" | "audio" | "video" | "file";
  encryptedMeta?: string;
}> {
  if (file.size <= 0) {
    throw new Error("Tệp trống không thể gửi");
  }
  if (file.size > MULTIPART_MAX_BYTES) {
    throw new Error("Tệp vượt quá giới hạn tối đa 500MB");
  }

  const finalName = explicitName || (file instanceof File ? file.name : "attachment.bin");
  const finalMime = explicitMime || file.type || "application/octet-stream";
  const msgType = inferMsgType(finalMime);

  // Fail-Closed: Bắt buộc mã hóa Zero-Knowledge phía trình duyệt, cấm tải tệp gốc lên R2
  const encPack = await encryptFileForChat(chatId, file, finalName, finalMime, memberUserIds);
  if (!encPack) {
    throw new Error("Không thể mã hóa đầu cuối tệp đính kèm. Đã chặn tải tệp gốc lên máy chủ.");
  }
  const uploadPayload: Blob = encPack.encryptedBlob;
  const serverFileName = "encrypted.enc";
  const serverMime = "application/octet-stream";

  if (uploadPayload.size <= SINGLE_PUT_MAX_BYTES) {
    onProgress?.(0);
    const ticket = await apiFetch<{ upload_url: string; media_key: string }>("/api/media/presign-upload", {
      method: "POST",
      body: JSON.stringify({
        chat_id: chatId,
        file_name: serverFileName,
        mime_type: serverMime,
        size_bytes: uploadPayload.size,
      }),
    });

    await putChunkWithXhr(ticket.upload_url, uploadPayload, serverMime, (loaded) => {
      onProgress?.(Math.min(100, Math.round((loaded / uploadPayload.size) * 100)));
    });
    onProgress?.(100);

    return {
      mediaKey: ticket.media_key,
      fileName: finalName,
      msgType,
      encryptedMeta: encPack?.encryptedMeta,
    };
  }

  const resumeKey = getResumeStorageKey(chatId, uploadPayload, `${finalName}_${encPack ? "e2ee" : "raw"}`);
  let state = loadSavedMultipart(resumeKey);

  if (!state) {
    const initRes = await apiFetch<{
      upload_id: string;
      media_key: string;
      part_size: number;
      total_parts: number;
    }>("/api/media/multipart/init", {
      method: "POST",
      body: JSON.stringify({
        chat_id: chatId,
        file_name: serverFileName,
        mime_type: serverMime,
        size_bytes: uploadPayload.size,
      }),
    });
    state = {
      uploadId: initRes.upload_id,
      mediaKey: initRes.media_key,
      partSize: initRes.part_size,
      totalParts: initRes.total_parts,
      completedParts: {},
      updatedAt: Date.now(),
    };
    saveMultipartState(resumeKey, state);
  }

  const { uploadId, mediaKey, partSize, totalParts } = state;
  const inFlightLoaded = new Map<number, number>();

  const reportAggregateProgress = () => {
    let uploadedBytes = 0;
    for (let p = 1; p <= totalParts; p++) {
      const start = (p - 1) * partSize;
      const end = Math.min(uploadPayload.size, p * partSize);
      const partLen = end - start;
      if (state!.completedParts[String(p)]) {
        uploadedBytes += partLen;
      } else {
        uploadedBytes += Math.min(partLen, inFlightLoaded.get(p) || 0);
      }
    }
    onProgress?.(Math.min(99, Math.round((uploadedBytes / uploadPayload.size) * 100)));
  };

  reportAggregateProgress();

  const missingParts: number[] = [];
  for (let p = 1; p <= totalParts; p++) {
    if (!state.completedParts[String(p)]) {
      missingParts.push(p);
    }
  }

  for (let offset = 0; offset < missingParts.length; offset += SIGN_BATCH_SIZE) {
    const batch = missingParts.slice(offset, offset + SIGN_BATCH_SIZE);
    const signRes = await apiFetch<{ urls: Record<string, string> }>("/api/media/multipart/sign-parts", {
      method: "POST",
      body: JSON.stringify({
        media_key: mediaKey,
        upload_id: uploadId,
        part_numbers: batch,
      }),
    });

    let cursor = 0;
    const workerCount = Math.min(PARALLEL_STREAMS, batch.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < batch.length) {
          const idx = cursor++;
          const partNum = batch[idx];
          const partUrl = signRes.urls[String(partNum)];
          if (!partUrl) {
            throw new Error(`Thiếu liên kết tải lên cho phân đoạn ${partNum}`);
          }
          const start = (partNum - 1) * partSize;
          const end = Math.min(uploadPayload.size, partNum * partSize);
          const blobSlice = uploadPayload.slice(start, end);

          const etag = await putChunkWithXhr(partUrl, blobSlice, null, (loaded) => {
            inFlightLoaded.set(partNum, loaded);
            reportAggregateProgress();
          });
          if (!etag) {
            throw new Error("R2 chưa trả về header ETag (kiểm tra CORS ExposeHeaders: ETag)");
          }
          inFlightLoaded.delete(partNum);
          state!.completedParts[String(partNum)] = etag;
          saveMultipartState(resumeKey, state!);
          reportAggregateProgress();
        }
      })
    );
  }

  const orderedParts = Array.from({ length: totalParts }, (_, i) => {
    const p = i + 1;
    return {
      part_number: p,
      etag: state!.completedParts[String(p)],
    };
  });

  await apiFetch("/api/media/multipart/complete", {
    method: "POST",
    body: JSON.stringify({
      media_key: mediaKey,
      upload_id: uploadId,
      parts: orderedParts,
    }),
  });

  clearMultipartState(resumeKey);
  onProgress?.(100);

  return {
    mediaKey,
    fileName: finalName,
    msgType,
    encryptedMeta: encPack?.encryptedMeta,
  };
}

export async function resolvePrivateMediaView(
  mediaKey: string,
  chatId?: string,
  encryptedMeta?: string
) {
  const cacheId = `${mediaKey}:${encryptedMeta || ""}`;
  const cached = viewCache.get(cacheId);
  if (cached && cached.exp > Date.now()) {
    return cached;
  }

  const res = await apiFetch<{
    view_url: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
  }>(`/api/media/presign-view?key=${encodeURIComponent(mediaKey)}`);

  if (chatId && encryptedMeta && (encryptedMeta.startsWith(E2EE_FILE_PREFIX) || encryptedMeta.startsWith(E2EE_FILE_PREFIX_V2))) {
    const envelope = await parseEncryptedFileEnvelope(chatId, encryptedMeta);
    if (!envelope) {
      throw new Error("Không giải mã được khóa tệp E2EE");
    }
    const cipherRes = await fetch(res.view_url);
    if (!cipherRes.ok) {
      throw new Error("Không tải được bản mã tệp từ R2");
    }
    const cipherBuf = await cipherRes.arrayBuffer();
    const plainBlob = await decryptFileBuffer(cipherBuf, envelope);
    const blobUrl = URL.createObjectURL(plainBlob);
    const entry = {
      url: blobUrl,
      fileName: envelope.name,
      mimeType: envelope.mime,
      sizeBytes: envelope.size || plainBlob.size,
      exp: Date.now() + 25 * 60 * 1000,
      isBlob: true,
    };
    viewCache.set(cacheId, entry);
    return entry;
  }

  const entry = {
    url: res.view_url,
    fileName: res.file_name,
    mimeType: res.mime_type,
    sizeBytes: res.size_bytes,
    exp: Date.now() + 12 * 60 * 1000,
  };
  viewCache.set(cacheId, entry);
  return entry;
}

export const getPrivateMediaUrl = resolvePrivateMediaView;
