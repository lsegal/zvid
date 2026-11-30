// One shared IndexedDB connection per database that reopens itself. The
// browser can close a connection under a long-lived tab (site data cleared,
// a storage error, another tab upgrading or deleting the database), and
// every later `transaction()` on it then throws "The database connection is
// closing". Caching that connection forever made every save after it fail,
// so a closed connection is dropped and the operation runs once more on a
// fresh one.

export type IdbConnection = {
  // Runs `operation` on the open connection, reopening it first if the
  // browser closed it.
  run<T>(operation: (database: IDBDatabase) => Promise<T>): Promise<T>;
  close(): void;
};

// `transaction()` on a closed or closing connection throws InvalidStateError
// before anything is written, so the operation is safe to run again.
export function isClosedConnectionError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "InvalidStateError"
  );
}

export function createIdbConnection(
  open: () => Promise<IDBDatabase>,
): IdbConnection {
  let current: Promise<IDBDatabase> | null = null;

  const forget = (pending: Promise<IDBDatabase>) => {
    if (current === pending) {
      current = null;
    }
  };

  const connect = () => {
    if (current) {
      return current;
    }
    const pending: Promise<IDBDatabase> = open().then((database) => {
      // Another tab upgrading or deleting the database waits on this one.
      database.onversionchange = () => {
        forget(pending);
        database.close();
      };
      // The browser closed the connection itself.
      database.onclose = () => forget(pending);
      return database;
    });
    current = pending;
    pending.catch(() => forget(pending));
    return pending;
  };

  return {
    async run(operation) {
      const pending = connect();
      const database = await pending;
      try {
        return await operation(database);
      } catch (error) {
        if (!isClosedConnectionError(error)) {
          throw error;
        }
        forget(pending);
        return operation(await connect());
      }
    },

    close() {
      const pending = current;
      current = null;
      void pending?.then((database) => database.close()).catch(() => {});
    },
  };
}

// Opens `name` at `version`, running `upgrade` when the stores need
// creating.
export function openIdbDatabase(
  factory: IDBFactory | undefined,
  name: string,
  version: number,
  upgrade: (database: IDBDatabase) => void,
) {
  if (!factory) {
    return Promise.reject(new Error("IndexedDB is unavailable"));
  }
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, version);
    request.onupgradeneeded = () => upgrade(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed to open ${name}`));
  });
}
