// Shared setup for the collaboration-config unit tests. The module reads
// import.meta.env and caches the page invite and relay ICE servers at module
// scope, so each test file loads it once with its own env and page.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Vite fills import.meta.env; Node leaves it undefined.
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.endsWith("/src/app/collaboration-config.ts")) {
      return result;
    }
    return {
      ...result,
      source: String(result.source).replaceAll(
        "import.meta.env",
        "globalThis.__viteEnv",
      ),
    };
  },
});

export type CollaborationConfigModule =
  typeof import("./collaboration-config.ts");

export const ORIGIN = "https://zvid.example.com";
export const SECRET = "abcdefghijklmnopqrstuvwxyz012345";
export const JOINED_ROOM_KEY = "zvid-joined-room";
export const COLLAB_KEY = "zvid-collaboration";
export const OVERRIDE_KEY = "zvid-signaling-override";

/** Loads collaboration-config with `env` standing in for import.meta.env. */
export async function loadCollaborationConfig(
  env: Record<string, string | boolean | undefined>,
): Promise<CollaborationConfigModule> {
  (globalThis as Record<string, unknown>).__viteEnv = env;
  return import("./collaboration-config.ts");
}

export function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

export function throwingStorage(
  reason: unknown = new Error("storage disabled"),
) {
  const fail = () => {
    throw reason;
  };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

/** Installs a fake `window` on `href`; returns the URLs history moved to. */
export function installWindow(
  href: string,
  storage: { localStorage?: unknown; sessionStorage?: unknown } = {},
) {
  const replacedHrefs: string[] = [];
  const location = { origin: ORIGIN, href };
  const historyState = { kept: true };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location,
      localStorage: storage.localStorage ?? memoryStorage(),
      sessionStorage: storage.sessionStorage ?? memoryStorage(),
      history: {
        state: historyState,
        replaceState(state: unknown, _title: string, next: string) {
          assert.equal(state, historyState);
          replacedHrefs.push(next);
          location.href = next;
        },
      },
    },
  });
  return replacedHrefs;
}

export function removeWindow() {
  Reflect.deleteProperty(globalThis, "window");
}

export function inviteHref(room: string, password?: string) {
  const url = new URL(`${ORIGIN}/`);
  url.searchParams.set("room", room);
  if (password) {
    url.hash = `password=${password}`;
  }
  return url.toString();
}
