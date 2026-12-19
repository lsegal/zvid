import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import {
  applyTheme,
  getTheme,
  readTheme,
  setTheme,
  subscribeTheme,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  themeMenuItem,
  writeTheme,
} from "./theme.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

// The document root and theme-color meta that applyTheme and
// theme-init.js touch.
function fakeDocument() {
  const meta = { content: "#2b2d41" };
  const root = { dataset: {} as Record<string, string> };
  return {
    meta,
    documentElement: root,
    querySelector: (selector: string) =>
      selector === 'meta[name="theme-color"]'
        ? {
            setAttribute: (_name: string, value: string) => {
              meta.content = value;
            },
          }
        : null,
  };
}

// Installs fake `document` and `localStorage` globals for getTheme/setTheme
// and returns a restore function.
function installGlobals(globals: {
  document?: unknown;
  localStorage?: unknown;
}): () => void {
  const saved = {
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  };
  for (const key of ["document", "localStorage"] as const) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: globals[key],
    });
  }
  return () => {
    for (const key of ["document", "localStorage"] as const) {
      const descriptor = saved[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
}

const initScript = readFileSync(
  new URL("../public/theme-init.js", import.meta.url),
  "utf8",
);

describe("theme", () => {
  it("persists the theme, starting dark", () => {
    const storage = memoryStorage();
    assert.equal(readTheme(storage), "dark");
    writeTheme(storage, "light");
    assert.equal(storage.getItem(THEME_STORAGE_KEY), "light");
    assert.equal(readTheme(storage), "light");
    writeTheme(storage, "dark");
    assert.equal(readTheme(storage), "dark");
  });

  it("starts dark when storage is unavailable", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    assert.equal(readTheme(broken), "dark");
    assert.doesNotThrow(() => writeTheme(broken, "light"));
    assert.equal(readTheme(undefined), "dark");
  });

  it("sets the root's theme and the title bar color", () => {
    const doc = fakeDocument();
    applyTheme("light", doc as unknown as Document);
    assert.equal(doc.documentElement.dataset.theme, "light");
    assert.equal(doc.meta.content, THEME_COLORS.light);
    applyTheme("dark", doc as unknown as Document);
    assert.equal(doc.documentElement.dataset.theme, "dark");
    assert.equal(doc.meta.content, THEME_COLORS.dark);
  });

  it("applies a saved light theme before the app loads", () => {
    for (const saved of [null, "dark", "light"]) {
      const storage = memoryStorage();
      if (saved) writeTheme(storage, saved === "light" ? "light" : "dark");
      const document = fakeDocument();
      runInNewContext(initScript, { localStorage: storage, document });
      const expected = readTheme(storage);
      assert.equal(
        document.documentElement.dataset.theme ?? "dark",
        expected,
        `saved ${saved}`,
      );
      assert.equal(document.meta.content, THEME_COLORS[expected]);
    }
  });

  it("leaves the first paint dark when storage throws", () => {
    const document = fakeDocument();
    const localStorage = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    runInNewContext(initScript, { localStorage, document });
    assert.equal(document.documentElement.dataset.theme, undefined);
  });

  it("reads the applied theme from the document root", () => {
    const doc = fakeDocument();
    const restore = installGlobals({ document: doc });
    try {
      assert.equal(getTheme(), "dark");
      doc.documentElement.dataset.theme = "light";
      assert.equal(getTheme(), "light");
      doc.documentElement.dataset.theme = "dark";
      assert.equal(getTheme(), "dark");
    } finally {
      restore();
    }
  });

  it("reads dark when there is no document", () => {
    const restore = installGlobals({});
    try {
      assert.equal(typeof document, "undefined");
      assert.equal(getTheme(), "dark");
    } finally {
      restore();
    }
  });

  it("saves, applies and announces a theme switch", () => {
    const doc = fakeDocument();
    const storage = memoryStorage();
    const restore = installGlobals({ document: doc, localStorage: storage });
    const seen: string[] = [];
    const unsubscribe = subscribeTheme(() => seen.push(getTheme()));
    try {
      setTheme("light");
      assert.equal(storage.getItem(THEME_STORAGE_KEY), "light");
      assert.equal(doc.documentElement.dataset.theme, "light");
      assert.equal(doc.meta.content, THEME_COLORS.light);
      assert.deepEqual(seen, ["light"]);

      setTheme("dark");
      assert.equal(storage.getItem(THEME_STORAGE_KEY), "dark");
      assert.equal(doc.documentElement.dataset.theme, "dark");
      assert.equal(doc.meta.content, THEME_COLORS.dark);
      assert.deepEqual(seen, ["light", "dark"]);

      unsubscribe();
      setTheme("light");
      assert.equal(doc.documentElement.dataset.theme, "light");
      assert.deepEqual(seen, ["light", "dark"]);
    } finally {
      unsubscribe();
      restore();
    }
  });

  it("notifies every subscriber and only those still subscribed", () => {
    const doc = fakeDocument();
    const restore = installGlobals({ document: doc });
    let first = 0;
    let second = 0;
    const offFirst = subscribeTheme(() => first++);
    const offSecond = subscribeTheme(() => second++);
    try {
      // No localStorage: the switch still applies.
      setTheme("light");
      assert.equal(doc.documentElement.dataset.theme, "light");
      assert.deepEqual([first, second], [1, 1]);
      offFirst();
      offFirst();
      setTheme("dark");
      assert.deepEqual([first, second], [1, 2]);
    } finally {
      offFirst();
      offSecond();
      restore();
    }
  });

  it("offers the other theme in the File menu", () => {
    const chosen: string[] = [];
    const toLight = themeMenuItem("dark", (theme) => chosen.push(theme));
    assert.equal(toLight.type, "item");
    assert.equal(toLight.label, "Light Theme");
    const toDark = themeMenuItem("light", (theme) => chosen.push(theme));
    assert.equal(toDark.label, "Dark Theme");
    assert.equal(toLight.id, "theme");
    toLight.onSelect?.();
    toDark.onSelect?.();
    assert.deepEqual(chosen, ["light", "dark"]);
  });
});
