// Moves media cached in IndexedDB into OPFS for `media-store.ts`.

import type {
  MediaBackendKind,
  MediaBlobBackend,
  MediaIndex,
} from "./media-store.ts";

type MigrateOptions = {
  index: MediaIndex;
  idb: MediaBlobBackend;
  opfs: () => Promise<MediaBlobBackend | null>;
};

// Moves files cached in IndexedDB into OPFS, deleting each IndexedDB copy
// once its OPFS copy is written. Without OPFS it only indexes files cached
// before the index existed, as least recently used.
export async function migrateMediaToOpfs({ index, idb, opfs }: MigrateOptions) {
  const ids = (await idb.listIds?.()) ?? [];
  if (!ids.length) {
    return 0;
  }
  const opfsBackend = await opfs();
  const records = new Map(
    (await index.list()).map((record) => [record.id, record]),
  );
  let moved = 0;
  for (const id of ids) {
    const record = records.get(id);
    if (record?.backend === "opfs") {
      await idb.remove(id);
      continue;
    }
    if (!opfsBackend && record) {
      continue;
    }
    const blob = await idb.read(id);
    if (!blob) {
      continue;
    }
    let kind: MediaBackendKind = "idb";
    if (opfsBackend) {
      try {
        await opfsBackend.write(id, blob);
        kind = "opfs";
      } catch {
        // Leave it in IndexedDB; the next run tries again.
      }
    }
    await index.put({
      id,
      size: blob.size,
      lastUsedAt: record?.lastUsedAt ?? 0,
      sessions: record?.sessions ?? [],
      backend: kind,
    });
    if (kind === "opfs") {
      await idb.remove(id);
      moved += 1;
    }
  }
  return moved;
}
