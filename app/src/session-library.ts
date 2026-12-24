// IndexedDB storage for the Sessions library: every session that was saved
// or opened, each kept as its own entry until the user deletes it. Like the
// workspace store, an entry holds only the serialized session (see
// workspace-session.ts); its media stays in the media cache.

import { createIdbConnection, openIdbDatabase } from "./idb-connection.ts";

const DB_NAME = "zvid-session-library";
const DB_VERSION = 1;
const ENTRIES_STORE = "entries";

export const SESSION_LIBRARY_UNTITLED = "Untitled Session";

export type SessionLibraryEntry = {
  id: string;
  name: string;
  createdAt: number;
  // When the entry was last saved or opened; the list is sorted by it.
  updatedAt: number;
  clipCount: number;
  // The output of serializeWorkspaceSession, with the undo history dropped.
  payload: string;
};

// What the list shows; the payload is read only when an entry is opened.
export type SessionLibrarySummary = Omit<SessionLibraryEntry, "payload">;

export type SessionLibraryStore = {
  list(): Promise<SessionLibrarySummary[]>;
  get(id: string): Promise<SessionLibraryEntry | null>;
  put(entry: SessionLibraryEntry): Promise<void>;
  // Changes some fields of an entry. Resolves false when it is gone.
  update(
    id: string,
    patch: Partial<Omit<SessionLibraryEntry, "id">>,
  ): Promise<boolean>;
  delete(id: string): Promise<void>;
  close(): void;
};

export function createSessionLibraryId() {
  return `session-${globalThis.crypto.randomUUID()}`;
}

// The name a session gets in the library: its own name without a file
// extension, or Untitled Session.
export function getSessionLibraryName(sessionName: string | null | undefined) {
  const name = (sessionName ?? "").trim().replace(/\.(lvp|zvd|als)$/i, "");
  return name || SESSION_LIBRARY_UNTITLED;
}

// "Name copy", then "Name copy 2", "Name copy 3"… skipping names in use.
export function getDuplicateName(name: string, existing: readonly string[]) {
  const taken = new Set(existing);
  const base = `${name} copy`;
  if (!taken.has(base)) {
    return base;
  }
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}

// Newest first.
export function sortSessionLibrary<
  T extends Pick<SessionLibrarySummary, "updatedAt">,
>(entries: readonly T[]) {
  return [...entries].sort((a, b) => b.updatedAt - a.updatedAt);
}

const RELATIVE_UNITS = [
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3_600 },
  { unit: "minute", seconds: 60 },
] as const;

// "Just now", "5 minutes ago", "Yesterday"; a date after a week.
export function formatSessionTime(time: number, now = Date.now()) {
  const elapsed = Math.max(0, (now - time) / 1000);
  if (elapsed < 60) {
    return "Just now";
  }
  if (elapsed < 7 * 86_400) {
    const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
    // At least a minute has passed here, so a unit always matches.
    const { unit, seconds } =
      RELATIVE_UNITS.find((candidate) => elapsed >= candidate.seconds) ??
      RELATIVE_UNITS[RELATIVE_UNITS.length - 1];
    const text = format.format(-Math.floor(elapsed / seconds), unit);
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  return new Date(time).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function toSummary(raw: SessionLibraryEntry): SessionLibrarySummary {
  const { payload: _payload, ...summary } = raw;
  return summary;
}

function isEntry(raw: unknown): raw is SessionLibraryEntry {
  if (!raw || typeof raw !== "object") {
    return false;
  }
  const entry = raw as Partial<SessionLibraryEntry>;
  return (
    typeof entry.id === "string" &&
    typeof entry.name === "string" &&
    typeof entry.updatedAt === "number" &&
    typeof entry.payload === "string"
  );
}

function normalizeEntry(raw: SessionLibraryEntry): SessionLibraryEntry {
  return {
    id: raw.id,
    name: raw.name,
    createdAt:
      typeof raw.createdAt === "number" ? raw.createdAt : raw.updatedAt,
    updatedAt: raw.updatedAt,
    clipCount: typeof raw.clipCount === "number" ? raw.clipCount : 0,
    payload: raw.payload,
  };
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Session library request failed"));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Session library write aborted"));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Session library write failed"));
  });
}

export function createSessionLibraryStore(
  factory?: IDBFactory,
): SessionLibraryStore {
  const connection = createIdbConnection(() =>
    openIdbDatabase(
      factory ?? globalThis.indexedDB,
      DB_NAME,
      DB_VERSION,
      (database) => {
        if (!database.objectStoreNames.contains(ENTRIES_STORE)) {
          database.createObjectStore(ENTRIES_STORE, { keyPath: "id" });
        }
      },
    ),
  );

  return {
    list() {
      return connection.run(async (database) => {
        const transaction = database.transaction(ENTRIES_STORE, "readonly");
        const raw = await requestResult(
          transaction.objectStore(ENTRIES_STORE).getAll(),
        );
        return sortSessionLibrary(
          raw.filter(isEntry).map((entry) => toSummary(normalizeEntry(entry))),
        );
      });
    },

    get(id) {
      return connection.run(async (database) => {
        const transaction = database.transaction(ENTRIES_STORE, "readonly");
        const raw: unknown = await requestResult(
          transaction.objectStore(ENTRIES_STORE).get(id),
        );
        return isEntry(raw) ? normalizeEntry(raw) : null;
      });
    },

    put(entry) {
      return connection.run(async (database) => {
        const transaction = database.transaction(ENTRIES_STORE, "readwrite");
        transaction.objectStore(ENTRIES_STORE).put(entry);
        await transactionDone(transaction);
      });
    },

    update(id, patch) {
      return connection.run(async (database) => {
        const transaction = database.transaction(ENTRIES_STORE, "readwrite");
        const store = transaction.objectStore(ENTRIES_STORE);
        const raw: unknown = await requestResult(store.get(id));
        if (!isEntry(raw)) {
          await transactionDone(transaction);
          return false;
        }
        store.put({ ...normalizeEntry(raw), ...patch, id });
        await transactionDone(transaction);
        return true;
      });
    },

    delete(id) {
      return connection.run(async (database) => {
        const transaction = database.transaction(ENTRIES_STORE, "readwrite");
        transaction.objectStore(ENTRIES_STORE).delete(id);
        await transactionDone(transaction);
      });
    },

    close() {
      connection.close();
    },
  };
}

let defaultStore: SessionLibraryStore | null = null;

export function getSessionLibraryStore() {
  defaultStore ??= createSessionLibraryStore();
  return defaultStore;
}
