import type * as Y from "yjs";

type JsonPrimitive = boolean | number | string | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}

function toJsonObject(value: object) {
  const next: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    const normalized = toJsonValue(entry);
    if (normalized !== undefined) {
      next[key] = normalized;
    }
  }
  return next;
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (isJsonPrimitive(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => toJsonValue(entry) ?? null);
  }
  if (typeof value === "object") {
    return toJsonObject(value);
  }
  return undefined;
}

function jsonEquals(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function materializeState<T extends Record<string, unknown>>(
  root: Y.Map<unknown>,
  initialState: T,
) {
  return {
    ...cloneJson(initialState),
    ...(root.toJSON() as Partial<T>),
  };
}

export function applyStateToRoot<T extends Record<string, unknown>>(
  root: Y.Map<unknown>,
  state: T,
) {
  const normalized = toJsonValue(state);
  if (
    !normalized ||
    Array.isArray(normalized) ||
    typeof normalized !== "object"
  ) {
    throw new Error("Collaborative project state must be a JSON object.");
  }

  const nextEntries = Object.entries(normalized);
  const nextKeys = new Set(nextEntries.map(([key]) => key));

  for (const key of Array.from(root.keys())) {
    if (!nextKeys.has(key)) {
      root.delete(key);
    }
  }

  for (const [key, value] of nextEntries) {
    if (!jsonEquals(root.get(key), value)) {
      root.set(key, value);
    }
  }
}
