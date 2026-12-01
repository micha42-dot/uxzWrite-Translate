import type { ChatSession } from '../types';

const DB_NAME = 'uxz_chat_db';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const MAX_STATIC_CHAT_SESSIONS = 40;

let fallbackSessions: ChatSession[] = [];

function openChatDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

function sortSessionsDesc(list: ChatSession[]): ChatSession[] {
  return [...list]
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
    .slice(0, MAX_STATIC_CHAT_SESSIONS);
}

export async function idbLoadChatSessions(): Promise<ChatSession[]> {
  try {
    const db = await openChatDb();
    return await new Promise<ChatSession[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as ChatSession[]) : [];
        const sorted = sortSessionsDesc(rows);
        fallbackSessions = sorted;
        resolve(sorted);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return fallbackSessions;
  }
}

export async function idbSaveChatSession(session: ChatSession): Promise<ChatSession[]> {
  fallbackSessions = sortSessionsDesc([
    session,
    ...fallbackSessions.filter((s) => s.id !== session.id),
  ]);
  try {
    const db = await openChatDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(session);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const all = sortSessionsDesc(
          Array.isArray(getAllReq.result) ? (getAllReq.result as ChatSession[]) : []
        );
        const keepIds = new Set(all.map((s) => s.id));
        const rawList = Array.isArray(getAllReq.result) ? (getAllReq.result as ChatSession[]) : [];
        for (const item of rawList) {
          if (!keepIds.has(item.id)) {
            store.delete(item.id);
          }
        }
        fallbackSessions = all;
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return fallbackSessions;
  } catch {
    return fallbackSessions;
  }
}

export async function idbDeleteChatSession(id: string): Promise<ChatSession[]> {
  fallbackSessions = fallbackSessions.filter((s) => s.id !== id);
  try {
    const db = await openChatDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return await idbLoadChatSessions();
  } catch {
    return fallbackSessions;
  }
}

export async function idbClearChatSessions(): Promise<void> {
  fallbackSessions = [];
  try {
    const db = await openChatDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}
