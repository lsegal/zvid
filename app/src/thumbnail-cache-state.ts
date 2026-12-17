// Bookkeeping for the shared thumbnail cache: its entries and the thumbnail
// each owner asks for and shows.

export type ThumbnailEntry = {
  status: "pending" | "ready" | "failed";
  sourceUrl: string;
  url?: string;
};

// The key each owner currently asks for, and the key it last showed.
export type ThumbnailOwners = {
  current: Map<string, string>;
  shown: Map<string, string>;
};

function isSettled(entry: ThumbnailEntry | undefined) {
  return entry?.status === "ready" || entry?.status === "failed";
}

// Owners show their current thumbnail once it has settled.
export function updateShownKeys(
  owners: ThumbnailOwners,
  entries: ReadonlyMap<string, ThumbnailEntry>,
) {
  for (const [owner, key] of owners.current) {
    if (isSettled(entries.get(key)) || !owners.shown.has(owner)) {
      owners.shown.set(owner, key);
    }
  }
  for (const owner of owners.shown.keys()) {
    if (!owners.current.has(owner)) {
      owners.shown.delete(owner);
    }
  }
}

export function shownKeysChanged(
  previous: ReadonlyMap<string, string>,
  shown: ReadonlyMap<string, string>,
) {
  return (
    previous.size !== shown.size ||
    [...shown].some(([owner, key]) => previous.get(owner) !== key)
  );
}

// Whether an entry needs (re)decoding: it is missing, or its decode failed
// for a source URL that has since changed.
export function needsDecode(
  entry: ThumbnailEntry | undefined,
  sourceUrl: string,
) {
  return !entry || (entry.status === "failed" && entry.sourceUrl !== sourceUrl);
}

function revokeEntry(entry: ThumbnailEntry, revoke: (url: string) => void) {
  if (entry.url) {
    revoke(entry.url);
  }
}

// Drops settled entries that `keep` rejects, revoking their URLs. Pending
// entries stay so a decode already running is not started twice.
export function releaseEntries(
  entries: Map<string, ThumbnailEntry>,
  keep: (key: string) => boolean,
  revoke: (url: string) => void,
) {
  let changed = false;
  for (const [key, entry] of entries) {
    if (entry.status === "pending" || keep(key)) {
      continue;
    }

    revokeEntry(entry, revoke);
    entries.delete(key);
    changed = true;
  }
  return changed;
}

export function revokeEntries(
  entries: Map<string, ThumbnailEntry>,
  revoke: (url: string) => void,
) {
  for (const entry of entries.values()) {
    revokeEntry(entry, revoke);
  }
  entries.clear();
}

// Records a finished decode on its entry, or drops the entry and revokes the
// URL when the thumbnail is no longer wanted.
export function settleEntry(
  entries: Map<string, ThumbnailEntry>,
  key: string,
  result: { url?: string; failed: boolean; wanted: boolean },
  revoke: (url: string) => void,
) {
  const entry = entries.get(key);
  if (entry && result.wanted) {
    entry.status = result.url && !result.failed ? "ready" : "failed";
    entry.url = result.url;
    return;
  }

  if (result.url) {
    revoke(result.url);
  }
  entries.delete(key);
}
