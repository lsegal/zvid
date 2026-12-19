import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { FontFace } from "./text-font-catalog.ts";
import {
  getMissingFonts,
  isFontFaceReady,
  loadFontFace,
  retryMissingFonts,
} from "./text-font-loading.ts";

// A fake document stands in for the browser. `fonts.load` and the canvas
// context are swapped per test to decide whether a face loads.

type FakeContext = {
  font: string;
  measureText: (text: string) => { width: number };
};

const browser: {
  load: (spec: string) => Promise<unknown[]>;
  context: () => FakeContext | null;
} = {
  load: async () => [{}],
  context: () => null,
};

const fakeDocument = {
  fonts: { load: (spec: string) => browser.load(spec) },
  createElement: (tag: string) => {
    assert.equal(tag, "canvas");
    return { getContext: () => browser.context() };
  },
  head: { append() {} },
};

Object.assign(globalThis, {
  window: new EventTarget(),
  document: fakeDocument,
});

afterEach(() => {
  browser.load = async () => [{}];
  browser.context = () => null;
  Object.assign(globalThis, { document: fakeDocument });
});

function face(value: string, weight = 400, italic = false): FontFace {
  return { value, cssFamily: value, weight, italic };
}

// A canvas context whose text is wider only in the families `installed` has.
function canvasWith(installed: readonly string[]) {
  const fonts: string[] = [];
  const context: FakeContext = {
    font: "",
    measureText: () => {
      fonts.push(context.font);
      const wider = installed.some((family) => context.font.includes(family));
      return { width: wider ? 120 : 100 };
    },
  };
  return { context, fonts };
}

describe("local fonts", () => {
  it("are ready when the machine has them", async () => {
    const { context, fonts } = canvasWith(["Menlo"]);
    browser.context = () => context;
    const menlo = face("local:Menlo");
    assert.equal(isFontFaceReady(menlo), false);
    await loadFontFace(menlo);
    assert.equal(isFontFaceReady(menlo), true);
    assert.equal(getMissingFonts().has("local:Menlo"), false);
    // Compared against the first generic family it would fall back to.
    assert.deepEqual(fonts, ["72px monospace", '72px "Menlo", monospace']);
  });

  it("are missing when no generic family measures differently", async () => {
    const { context, fonts } = canvasWith([]);
    browser.context = () => context;
    await loadFontFace(face("local:Nowhere Sans"));
    assert.ok(getMissingFonts().has("local:Nowhere Sans"));
    assert.deepEqual(fonts, [
      "72px monospace",
      '72px "Nowhere Sans", monospace',
      "72px serif",
      '72px "Nowhere Sans", serif',
      "72px sans-serif",
      '72px "Nowhere Sans", sans-serif',
    ]);
  });

  it("are assumed available without a 2D canvas context", async () => {
    const loads: string[] = [];
    browser.load = async (spec) => {
      loads.push(spec);
      return [];
    };
    const futura = face("local:Futura");
    await loadFontFace(futura);
    assert.equal(isFontFaceReady(futura), true);
    assert.equal(getMissingFonts().has("local:Futura"), false);
    assert.deepEqual(loads, [], "asked the font set for a local font");
  });
});

describe("faces that fail to load", () => {
  it("are missing when loading throws", async () => {
    browser.load = async () => {
      throw new Error("bad font spec");
    };
    const broken = face("Broken Bundled");
    await loadFontFace(broken);
    assert.ok(getMissingFonts().has("Broken Bundled"));
    assert.equal(isFontFaceReady(broken), true);
  });

  it("are all loaded afresh once another face of the font loads", async () => {
    browser.load = async () => [];
    const regular = face("Flaky Bundled", 400);
    const bold = face("Flaky Bundled", 700);
    await loadFontFace(regular);
    await loadFontFace(bold);
    assert.ok(getMissingFonts().has("Flaky Bundled"));

    browser.load = async () => [{}];
    await retryMissingFonts();
    assert.equal(getMissingFonts().has("Flaky Bundled"), false);
    assert.equal(isFontFaceReady(regular), true);
    assert.equal(isFontFaceReady(bold), true);
  });

  it("are not retried outside a document", async () => {
    browser.load = async () => [];
    await loadFontFace(face("Offline Bundled"));
    assert.ok(getMissingFonts().has("Offline Bundled"));

    let loads = 0;
    browser.load = async () => {
      loads++;
      return [{}];
    };
    Object.assign(globalThis, { document: undefined });
    await retryMissingFonts();
    assert.equal(loads, 0);
    assert.ok(getMissingFonts().has("Offline Bundled"));
  });
});

describe("outside a document", () => {
  it("every face is ready and nothing loads", async () => {
    let loads = 0;
    browser.load = async () => {
      loads++;
      return [{}];
    };
    Object.assign(globalThis, { document: undefined });
    const headless = face("Headless Bundled");
    assert.equal(isFontFaceReady(headless), true);
    await loadFontFace(headless);
    assert.equal(loads, 0);
  });
});
