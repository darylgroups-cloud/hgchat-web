import Dexie, { type EntityTable } from "dexie";
import type { ChatMessage, ChatRoomItem, ContactItem } from "../types/chat";
import { decryptLocalText, encryptLocalText } from "./e2ee";

export interface OfflineOutboxItem {
  local_id?: number;
  client_msg_id: string;
  chat_id: string;
  sender_id: string;
  content: string;
  msg_type: string;
  reply_to_id: string;
  media_key: string;
  created_at: number;
}

class HgChatOfflineDatabase extends Dexie {
  chats!: EntityTable<ChatRoomItem, "id">;
  messages!: EntityTable<ChatMessage, "id">;
  contacts!: EntityTable<ContactItem, "user_id">;
  outbox!: EntityTable<OfflineOutboxItem, "local_id">;

  constructor() {
    super("hgchat_offline_v1");
    this.version(1).stores({
      chats: "id, created_at, unread_count",
      messages: "id, chat_id, created_at, [chat_id+created_at]",
      contacts: "user_id, username, display_name, status",
      outbox: "++local_id, client_msg_id, chat_id, created_at",
    });
  }
}

export const offlineDb = new HgChatOfflineDatabase();

async function protectMessageForDisk(msg: ChatMessage): Promise<ChatMessage> {
  return {
    ...msg,
    content: await encryptLocalText(msg.content),
  };
}

async function restoreMessageFromDisk(msg: ChatMessage): Promise<ChatMessage> {
  return {
    ...msg,
    content: await decryptLocalText(msg.content),
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
      const already = await navigator.storage.persisted?.();
      if (already) return true;
      return await navigator.storage.persist();
    }
  } catch {}
  return false;
}

export async function getCachedChats(): Promise<ChatRoomItem[]> {
  try {
    const all = await offlineDb.chats.toArray();
    return all.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  } catch {
    return [];
  }
}

export async function cacheChats(list: ChatRoomItem[]): Promise<void> {
  try {
    await offlineDb.transaction("rw", offlineDb.chats, async () => {
      const validIds = new Set(list.map((c) => c.id));
      const existingKeys = await offlineDb.chats.toCollection().primaryKeys();
      const staleIds = existingKeys.filter((id) => !validIds.has(String(id)));
      if (staleIds.length > 0) {
        await offlineDb.chats.bulkDelete(staleIds as string[]);
      }
      if (list.length > 0) {
        await offlineDb.chats.bulkPut(list);
      }
    });
  } catch {}
}

export async function getCachedMessages(chatId: string): Promise<ChatMessage[]> {
  try {
    const rows = await offlineDb.messages.where("chat_id").equals(chatId).toArray();
    const restored = await Promise.all(rows.map(restoreMessageFromDisk));
    return restored.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  } catch {
    return [];
  }
}

export async function cacheMessages(chatId: string, list: ChatMessage[]): Promise<void> {
  if (!chatId || list.length === 0) return;
  try {
    const protectedList = await Promise.all(list.map(protectMessageForDisk));
    await offlineDb.messages.bulkPut(protectedList);
  } catch {}
}

export async function upsertCachedMessage(msg: ChatMessage): Promise<void> {
  if (!msg?.id) return;
  try {
    await offlineDb.messages.put(await protectMessageForDisk(msg));
  } catch {}
}

export async function deleteCachedMessage(msgId: string): Promise<void> {
  if (!msgId) return;
  try {
    await offlineDb.messages.delete(msgId);
  } catch {}
}

export async function getCachedContacts(): Promise<ContactItem[]> {
  try {
    return await offlineDb.contacts.toArray();
  } catch {
    return [];
  }
}

export async function cacheContacts(list: ContactItem[]): Promise<void> {
  try {
    await offlineDb.transaction("rw", offlineDb.contacts, async () => {
      await offlineDb.contacts.clear();
      if (list.length > 0) {
        await offlineDb.contacts.bulkPut(list);
      }
    });
  } catch {}
}

export async function enqueueOfflineMessage(
  item: Omit<OfflineOutboxItem, "local_id">
): Promise<{ outboxItem: OfflineOutboxItem; optimisticMsg: ChatMessage }> {
  const optimisticMsg: ChatMessage = {
    id: item.client_msg_id,
    chat_id: item.chat_id,
    sender_id: item.sender_id,
    reply_to_id: item.reply_to_id,
    content: item.content,
    msg_type: item.msg_type,
    media_key: item.media_key,
    reactions_json: "{}",
    is_pinned: 0,
    edited_at: 0,
    expires_at: 0,
    created_at: item.created_at,
  };
  let localId = Date.now();
  try {
    const protectedItem: Omit<OfflineOutboxItem, "local_id"> = {
      ...item,
      content: await encryptLocalText(item.content),
    };
    const added = await offlineDb.outbox.add(protectedItem);
    localId = Number(added);
    await offlineDb.messages.put(await protectMessageForDisk(optimisticMsg));
  } catch {}
  return {
    outboxItem: { ...item, local_id: localId },
    optimisticMsg,
  };
}

export async function getOutboxItems(): Promise<OfflineOutboxItem[]> {
  try {
    const items = await offlineDb.outbox.orderBy("created_at").toArray();
    return await Promise.all(
      items.map(async (it) => ({
        ...it,
        content: await decryptLocalText(it.content),
      }))
    );
  } catch {
    return [];
  }
}

export async function removeOutboxItem(localId: number, tempMsgId?: string): Promise<void> {
  try {
    await offlineDb.outbox.delete(localId);
    if (tempMsgId) {
      await offlineDb.messages.delete(tempMsgId);
    }
  } catch {}
}

export async function clearCachedChatData(chatId: string): Promise<void> {
  if (!chatId) return;
  try {
    await offlineDb.messages.where("chat_id").equals(chatId).delete();
  } catch {}
  try {
    await offlineDb.chats.delete(chatId);
  } catch {}
}

export async function clearOfflineCache(): Promise<void> {
  try {
    await Promise.all([
      offlineDb.chats.clear(),
      offlineDb.messages.clear(),
      offlineDb.contacts.clear(),
      offlineDb.outbox.clear(),
    ]);
  } catch {}
}

export function normalizeVietnameseSearch(input: string): string {
  return (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesVietnameseQuery(content: string, query: string): boolean {
  const normQuery = normalizeVietnameseSearch(query);
  if (!normQuery) return false;
  const normContent = normalizeVietnameseSearch(content);
  if (!normContent) return false;
  const tokens = normQuery.split(" ").filter(Boolean);
  return tokens.every((t) => normContent.includes(t));
}

function isSearchablePlaintextMessage(msg: ChatMessage): boolean {
  if (!msg || (msg.msg_type !== "text" && msg.msg_type !== "file")) return false;
  const c = (msg.content || "").trim();
  if (!c) return false;
  if (
    c.startsWith("hg_e2ee:") ||
    c.startsWith("hg_loc:") ||
    c.startsWith("[Tin nhắn mã hóa E2EE") ||
    c.startsWith("[Khóa phiên nhắn tin")
  ) {
    return false;
  }
  return true;
}

export async function searchLocalMessages(
  query: string,
  chatId?: string,
  limit = 80
): Promise<ChatMessage[]> {
  const normQuery = normalizeVietnameseSearch(query);
  if (!normQuery) return [];
  try {
    const rows = chatId
      ? await offlineDb.messages.where("chat_id").equals(chatId).toArray()
      : await offlineDb.messages.toArray();
    const restored = await Promise.all(rows.map(restoreMessageFromDisk));
    return restored
      .filter((m) => isSearchablePlaintextMessage(m) && matchesVietnameseQuery(m.content, normQuery))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      .slice(0, limit);
  } catch {
    return [];
  }
}
