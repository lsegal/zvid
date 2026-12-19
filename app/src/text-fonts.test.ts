import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  getMissingFonts,
  isFontFaceReady,
  loadFontFace,
  loadGoogleStylesheet,
  loadTextFaces,
  MISSING_FONT_RETRY_MS,
  resolveFontFace,
  retryMissingFonts,
  subscribeFonts,
} from "./text-fonts.ts";

// A font that fails to load once, such as while the network is down, is
// loaded again later instead of staying missing until a reload (#1844).
// A fake document stands in for the browser: whether a stylesheet or a face
// loads is decided by `network`.

const network = { up: true };
const appended: { href: string }[] = [];

type FakeLink = {
  href: string;
  onload?: () => void;
  onerror?: () => void;
  remove: () => void;
};

Object.assign(globalThis, {
  window: new EventTarget(),
  document: {
    fonts: { load: async () => (network.up ? [{}] : []) },
    createElement: (): FakeLink => ({ href: "", remove() {} }),
    head: {
      append(link: FakeLink) {
        appended.push(link);
        queueMicrotask(() => (network.up ? link.onload : link.onerror)?.());
      },
    },
  },
});

afterEach(() => {
  network.up = true;
  mock.restoreAll();
});

function face(value: string, weight = 400) {
  return resolveFontFace(value, weight, false, new Set());
}

describe("missing fonts", () => {
  it("are drawn in the default font until they load", async () => {
    network.up = false;
    const lobster = face("google:Lobster");
    assert.equal(isFontFaceReady(lobster), false);
    await loadFontFace(lobster);
    assert.ok(getMissingFonts().has("google:Lobster"));
    assert.equal(isFontFaceReady(lobster), true);
    assert.equal(resolveFontFace("google:Lobster", 400, false).value, "Inter");
  });

  it("load again once another Google font loads", async () => {
    network.up = false;
    await loadFontFace(face("google:Bangers"));
    assert.ok(getMissingFonts().has("google:Bangers"));
    network.up = true;
    let notified = 0;
    const unsubscribe = subscribeFonts(() => notified++);
    await loadFontFace(face("google:Pacifico"));
    await retryMissingFonts();
    unsubscribe();
    assert.equal(getMissingFonts().has("google:Bangers"), false);
    assert.ok(notified > 0);
    assert.equal(
      resolveFontFace("google:Bangers", 400, false).value,
      "google:Bangers",
    );
  });

  it("load again when the browser is back online", async () => {
    network.up = false;
    await loadFontFace(face("google:Caveat"));
    network.up = true;
    window.dispatchEvent(new Event("online"));
    await retryMissingFonts();
    assert.equal(getMissingFonts().has("google:Caveat"), false);
  });

  it("load again when asked for after the retry delay", async () => {
    const now = Date.now();
    const clock = mock.method(Date, "now", () => now);
    network.up = false;
    const monoton = face("google:Monoton", 700);
    await loadFontFace(monoton);
    network.up = true;
    const before = appended.length;
    await loadFontFace(monoton);
    assert.equal(appended.length, before, "retried before the delay");
    assert.ok(getMissingFonts().has("google:Monoton"));

    clock.mock.mockImplementation(() => now + MISSING_FONT_RETRY_MS);
    await loadFontFace(monoton);
    assert.equal(getMissingFonts().has("google:Monoton"), false);
    // Ready now, so asking again loads nothing.
    const after = appended.length;
    await loadFontFace(monoton);
    assert.equal(appended.length, after);
  });

  it("share one load of a face asked for twice", async () => {
    const shrikhand = face("google:Shrikhand");
    const first = loadFontFace(shrikhand);
    assert.equal(loadFontFace(shrikhand), first);
    await first;
  });
});

describe("loadGoogleStylesheet", () => {
  it("fetches a stylesheet that failed again", async () => {
    network.up = false;
    const url = "https://fonts.googleapis.com/css2?family=Retry";
    const first = loadGoogleStylesheet(url);
    assert.equal(await first, false);
    network.up = true;
    const second = loadGoogleStylesheet(url);
    assert.notEqual(second, first);
    assert.equal(await second, true);
    assert.equal(loadGoogleStylesheet(url), second);
  });
});

describe("loadTextFaces", () => {
  it("loads each style's face at its nearest weight and skips empty slots", async () => {
    const specs: string[] = [];
    mock.method(document.fonts, "load", async (spec: string) => {
      specs.push(spec);
      return [{}];
    });
    function* styles() {
      yield undefined;
      yield { font: "Bebas Neue", weight: 700, italic: true };
      yield { font: "Anton", weight: 400, italic: false };
    }
    const loaded = await loadTextFaces(styles());
    assert.deepEqual(loaded, [undefined, undefined, undefined]);
    assert.deepEqual(specs.map((spec) => spec.split(",")[0]).sort(), [
      '400 32px "Anton"',
      'italic 400 32px "Bebas Neue"',
    ]);
    const bebas = resolveFontFace("Bebas Neue", 700, true);
    assert.equal(bebas.weight, 400);
    assert.equal(isFontFaceReady(bebas), true);
  });

  it("resolves at once for no styles", async () => {
    assert.deepEqual(await loadTextFaces([]), []);
    assert.deepEqual(await loadTextFaces([undefined]), [undefined]);
  });

  it("loads the default font in place of a missing one", async () => {
    network.up = false;
    await loadFontFace(face("google:Nosifer"));
    assert.ok(getMissingFonts().has("google:Nosifer"));
    network.up = true;
    const before = appended.length;
    const specs: string[] = [];
    mock.method(document.fonts, "load", async (spec: string) => {
      specs.push(spec);
      return [{}];
    });
    await loadTextFaces([
      { font: "google:Nosifer", weight: 600, italic: false },
    ]);
    assert.equal(appended.length, before, "fetched the missing font again");
    assert.ok(specs.every((spec) => !spec.includes("Nosifer")));
    assert.equal(resolveFontFace("google:Nosifer", 600, false).value, "Inter");
  });
});
