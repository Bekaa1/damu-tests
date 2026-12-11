"use client";

export type InterviewDraft = {
  assignmentId: string;
  id: string;
  counts: number[];
  uploaded: number[];
  elapsedMs: number;
  registered: boolean;
  finish: boolean;
  submitted: boolean;
};

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("assessflow-interview-drafts", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("drafts", { keyPath: "assignmentId" });
        request.result.createObjectStore("parts");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Interview storage is locked"));
    });
  }
  return database;
}

async function read<T>(store: string, key: IDBValidKey) {
  const db = await openDatabase();
  return new Promise<T | undefined>((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function write(operation: (stores: IDBTransaction) => void) {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["drafts", "parts"], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Interview storage failed"));
    tx.onerror = () => reject(tx.error);
    operation(tx);
  });
}

export const readInterviewDraft = (assignmentId: string) => read<InterviewDraft>("drafts", assignmentId);
export const readInterviewChunk = (id: string, segment: number, index: number) =>
  read<Blob>("parts", [id, segment, index]);

export function saveInterviewDraft(
  draft: InterviewDraft,
  change?: { segment: number; index: number; blob?: Blob },
) {
  return write(tx => {
    tx.objectStore("drafts").put(draft);
    if (change) {
      const key = [draft.id, change.segment, change.index];
      if (change.blob) tx.objectStore("parts").put(change.blob, key);
      else tx.objectStore("parts").delete(key);
    }
  });
}

export function removeInterviewDraft(draft: InterviewDraft) {
  return write(tx => {
    tx.objectStore("drafts").delete(draft.assignmentId);
    tx.objectStore("parts").delete(IDBKeyRange.bound([draft.id], [draft.id, []]));
  });
}
