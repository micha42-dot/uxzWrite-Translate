import { CHAT_PAGE_SIZE, type ChatCursor } from './chatPages';
import type { ChatSession } from '../types';

const STORE = 'sessions';

function openChatDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('uxz_chat_db', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(STORE)
        ? request.transaction!.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('by_update', ['updatedAt', 'id']);
    };
    request.onblocked = () => reject(new Error('Please close other üxz tabs to update the chat history.'));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbLoadChatSessions(before?: ChatCursor): Promise<ChatSession[]> {
  const db = await openChatDb();
  try {
    return await new Promise<ChatSession[]>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const bound = before ? IDBKeyRange.upperBound([before.updatedAt, before.id], true) : undefined;
      const cursor = tx.objectStore(STORE).index('by_update').openCursor(bound, 'prev');
      const rows: ChatSession[] = [];
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        rows.push(cursor.result.value);
        if (rows.length < CHAT_PAGE_SIZE) cursor.result.continue();
      };
      tx.oncomplete = () => resolve(rows);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function writeChat(operation: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openChatDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      operation(tx.objectStore(STORE));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function idbSaveChatSession(session: ChatSession, expected?: string) {
  let saved = false;
  await writeChat(store => {
    const read = store.get(session.id);
    read.onsuccess = () => {
      if (read.result?.updatedAt !== expected) return;
      store.put(session);
      saved = true;
    };
  });
  return saved;
}
export const idbDeleteChatSession = (id: string) => writeChat(store => store.delete(id));
export const idbClearChatSessions = () => writeChat(store => store.clear());
