export type GenerationHistoryEntry = {
  id: string;
  image: string;
  prompt: string;
  model?: string; // Older IndexedDB entries do not record a model.
  size: string;
  createdAt: number;
};

const HISTORY_DB_NAME = "ai-image-studio";
const HISTORY_STORE_NAME = "generation-history";
export const MAX_HISTORY_ITEMS = 12;

export function formatHistoryTime(timestamp: number) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

function openHistoryDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(HISTORY_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(HISTORY_STORE_NAME)) {
        const store = database.createObjectStore(HISTORY_STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开本地生成历史。"));
  });
}

export async function getGenerationHistory() {
  const database = await openHistoryDatabase();
  try {
    return await new Promise<GenerationHistoryEntry[]>((resolve, reject) => {
      const store = database.transaction(HISTORY_STORE_NAME).objectStore(HISTORY_STORE_NAME);
      const request = store.index("createdAt").getAll();
      request.onsuccess = () => resolve(request.result.reverse());
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function updateHistory(change: (store: IDBObjectStore) => void) {
  const database = await openHistoryDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(HISTORY_STORE_NAME, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("本地历史更新失败。"));
      change(transaction.objectStore(HISTORY_STORE_NAME));
    });
  } finally {
    database.close();
  }
}

export function saveGenerationHistory(entry: GenerationHistoryEntry) {
  return updateHistory(store => {
    store.put(entry);
    // 清理过期记录只需主键，无需把所有原图重新读进内存。
    const keys = store.index("createdAt").getAllKeys();
    keys.onsuccess = () => keys.result.slice(0, -MAX_HISTORY_ITEMS).forEach(id => store.delete(id));
  });
}

export function deleteGenerationHistory(id: string) {
  return updateHistory(store => store.delete(id));
}

export function clearGenerationHistory() {
  return updateHistory(store => store.clear());
}
