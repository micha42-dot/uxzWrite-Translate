import type { ChatSession } from '../types';

export const CHAT_PAGE_SIZE = 40;
export type ChatCursor = Pick<ChatSession, 'updatedAt' | 'id'>;

export function compareChats(a: ChatCursor, b: ChatCursor): number {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
