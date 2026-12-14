import React from "react";
import { MediaItem } from "./MediaLightbox";
import { ChatHeader, ChatHeaderProps } from "./ChatHeader";
import { ChatMessageList, ChatMessageListProps } from "./ChatMessageList";
import { ChatComposer, ChatComposerProps } from "./ChatComposer";

interface ChatMainAreaProps {
  mobileMenuOpen: boolean;
  activeChat: ChatHeaderProps["activeChat"] | null;
  onOpenLightbox: (state: { items: MediaItem[]; index: number }) => void;
  headerProps: Omit<ChatHeaderProps, "activeChat">;
  messageListProps: Omit<ChatMessageListProps, "activeChat">;
  composerProps: ChatComposerProps;
}

export const ChatMainArea: React.FC<ChatMainAreaProps> = ({
  mobileMenuOpen,
  activeChat,
  onOpenLightbox,
  headerProps,
  messageListProps,
  composerProps,
}) => {
  return (
    <main
      onClickCapture={(e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const anchor = target.closest("a") as HTMLAnchorElement | null;
        const imgEl = target.closest("img") as HTMLImageElement | null;
        const vidEl = target.closest("video") as HTMLVideoElement | null;
        if (anchor?.hasAttribute("download")) return;
        const rawHref = anchor?.getAttribute("href") || "";
        const isMediaLink =
          !anchor?.hasAttribute("download") &&
          (/\.(png|jpe?g|gif|webp|mp4|webm|mov)(\?|$)/i.test(rawHref) ||
            (rawHref.startsWith("blob:") && Boolean(anchor?.querySelector("img, video"))));
        const isMsgImg = imgEl && !imgEl.closest("header") && !imgEl.className.includes("rounded-full");
        if (!isMediaLink && !isMsgImg && !vidEl) return;

        const clickedUrl = isMediaLink ? anchor!.href : (vidEl?.currentSrc || vidEl?.src || imgEl?.src || "");
        if (!clickedUrl) return;
        e.preventDefault();
        e.stopPropagation();

        const mainEl = e.currentTarget;
        const collected: MediaItem[] = [];
        const seen = new Set<string>();
        mainEl.querySelectorAll("a[href], img, video").forEach((el) => {
          if (el.closest("header")) return;
          if (el.tagName === "A" && el.hasAttribute("download")) return;
          if (el.tagName === "IMG" && (el as HTMLElement).className.includes("rounded-full")) return;
          const u =
            el.tagName === "A"
              ? (el as HTMLAnchorElement).href
              : ((el as HTMLVideoElement).currentSrc || (el as HTMLImageElement).src || "");
          if (!u || seen.has(u)) return;
          const ok =
            /\.(png|jpe?g|gif|webp|mp4|webm|mov)(\?|$)/i.test(u) ||
            (u.startsWith("blob:") && Boolean(el.querySelector?.("img, video"))) ||
            el.tagName === "IMG" ||
            el.tagName === "VIDEO";
          if (!ok) return;
          seen.add(u);
          const isVid = el.tagName === "VIDEO" || /\.(mp4|webm|mov)(\?|$)/i.test(u);
          collected.push({ url: u, kind: isVid ? "video" : "image" });
        });
        const fallbackItem: MediaItem = { url: clickedUrl, kind: vidEl ? "video" : "image" };
        const items: MediaItem[] = collected.length > 0 ? collected : [fallbackItem];
        const idx = Math.max(0, items.findIndex((it) => it.url === clickedUrl));
        onOpenLightbox({ items, index: idx });
      }}
      className={`${mobileMenuOpen ? "hidden" : "flex"} md:flex flex-1 flex-col hg-chat-canvas min-w-0 relative`}
    >
      {!activeChat ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6">
          <div className="hg-group-card rounded-3xl px-7 py-8 max-w-sm w-full flex flex-col items-center space-y-3.5">
            <div className="w-16 h-16 rounded-3xl bg-black/35 border border-white/[0.1] flex items-center justify-center shadow-2xl">
              <img
                src="/logo.png"
                alt="HG CHAT"
                className="w-12 h-12 rounded-2xl object-cover"
              />
            </div>
            <h2 className="text-lg font-extrabold hg-brand-gradient">Chào mừng đến với HG CHAT</h2>
            <p className="text-xs hg-text-sub max-w-xs leading-relaxed">
              Chọn một cuộc trò chuyện bên trái hoặc vào mục <strong>Danh bạ</strong> để tìm kiếm & kết bạn.
            </p>
          </div>
        </div>
      ) : (
        <>
          <ChatHeader activeChat={activeChat} {...headerProps} />
          <ChatMessageList activeChat={activeChat} {...messageListProps} />
          <ChatComposer {...composerProps} />
        </>
      )}
    </main>
  );
};
