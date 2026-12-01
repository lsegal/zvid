// What the collaboration settings keep in localStorage. Only the
// collaborator's name and color persist; the signaling servers come from the
// build's config on every load, so a changed default reaches every profile
// (#1727).

export type PersistedCollaborationSettings = {
  name?: string;
  color?: string;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function buildPersistedCollaborationSettings({
  name,
  color,
}: PersistedCollaborationSettings): PersistedCollaborationSettings {
  return { name, color };
}

function parseSettings(raw: string | null) {
  if (!raw) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

// Reads the saved name and color, removing any signaling servers an older
// version saved alongside them.
export function readPersistedCollaborationSettings(
  storage: StorageLike,
  key: string,
): PersistedCollaborationSettings {
  const stored = parseSettings(storage.getItem(key));
  if (!stored) {
    return {};
  }
  const settings = buildPersistedCollaborationSettings({
    name: typeof stored.name === "string" ? stored.name : undefined,
    color: typeof stored.color === "string" ? stored.color : undefined,
  });
  if ("signaling" in stored) {
    storage.setItem(key, JSON.stringify(settings));
  }
  return settings;
}

// A signaling override set explicitly for this tab, such as by tests pointing
// the app at a local server. The app never writes it.
export function readSignalingOverride(storage: StorageLike, key: string) {
  return storage.getItem(key) ?? undefined;
}
