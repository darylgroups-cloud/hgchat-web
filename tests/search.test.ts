import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/e2ee", () => ({
  encryptLocalText: async (s: string) => s,
  decryptLocalText: async (s: string) => s,
}));

import { matchesVietnameseQuery, normalizeVietnameseSearch } from "../src/lib/offlineDb";

describe("Client-side Vietnamese Search Normalization (Web)", () => {
  it("normalizes Vietnamese diacritics and letter đ/Đ consistently", () => {
    expect(normalizeVietnameseSearch("Đặt lịch họp tuần này")).toBe("dat lich hop tuan nay");
    expect(normalizeVietnameseSearch("  Xin   chào  HG-Chat  ")).toBe("xin chao hg-chat");
  });

  it("matches multi-token queries regardless of accents or order", () => {
    const content = "Chiều mai mình gửi tài liệu hợp đồng dự án nhé!";
    expect(matchesVietnameseQuery(content, "hop dong du an")).toBe(true);
    expect(matchesVietnameseQuery(content, "tai lieu chieu mai")).toBe(true);
    expect(matchesVietnameseQuery(content, "hợp đồng")).toBe(true);
    expect(matchesVietnameseQuery(content, "khong ton tai")).toBe(false);
  });
});
