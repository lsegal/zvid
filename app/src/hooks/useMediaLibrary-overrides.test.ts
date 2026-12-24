import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyLocalMediaOverride,
  clearedMediaOverrides,
  pruneLocalMediaOverrides,
  storageClearedStatus,
} from "./useMediaLibrary-overrides.ts";

describe("applyLocalMediaOverride", () => {
  it("merges a patch and clears the error once ready", () => {
    const urls = new Map<string, string>();
    const next = applyLocalMediaOverride(
      { a: { availability: "offline", lastError: "gone" } },
      "a",
      { availability: "ready", previewUrl: "https://x/a" },
      urls,
    );
    assert.deepEqual(next, {
      a: { availability: "ready", previewUrl: "https://x/a" },
    });
  });

  it("drops an override left with nothing in it", () => {
    const next = applyLocalMediaOverride(
      { a: { thumbnailUrl: "t" }, b: { availability: "ready" } },
      "a",
      { thumbnailUrl: undefined },
      new Map(),
    );
    assert.deepEqual(Object.keys(next), ["b"]);
  });

  it("forgets the tab's object URL it replaces", () => {
    const urls = new Map([["a", "blob:old"]]);
    applyLocalMediaOverride(
      { a: { previewUrl: "blob:old" } },
      "a",
      { previewUrl: "blob:new" },
      urls,
    );
    assert.equal(urls.has("a"), false);
  });
});

describe("pruneLocalMediaOverrides", () => {
  it("keeps the same object while every item is still in the project", () => {
    const current = { a: { availability: "ready" as const } };
    assert.equal(
      pruneLocalMediaOverrides(current, new Set(["a"]), new Map()),
      current,
    );
  });

  it("drops removed items and their object URLs", () => {
    const urls = new Map([["b", "blob:b"]]);
    const next = pruneLocalMediaOverrides(
      { a: { availability: "ready" }, b: { previewUrl: "blob:b" } },
      new Set(["a"]),
      urls,
    );
    assert.deepEqual(next, { a: { availability: "ready" } });
    assert.equal(urls.size, 0);
  });
});

describe("storage cleared", () => {
  it("takes cleared media offline", () => {
    assert.deepEqual(clearedMediaOverrides({}, ["a"]), {
      a: { availability: "offline", lastError: "Its cached copy was cleared" },
    });
  });

  it("says how many files went offline", () => {
    assert.equal(storageClearedStatus(2, 0), "Cleared 2 cached media files.");
    assert.match(
      storageClearedStatus(1, 1),
      /^Cleared 1 cached media file\. 1 file in this session went offline\. /,
    );
    assert.equal(
      storageClearedStatus(3, 0, 2),
      "Cleared 3 cached media files. 2 files in this session are no longer cached and will be offline after a reload.",
    );
    assert.match(
      storageClearedStatus(2, 1, 1),
      /went offline\. .* 1 file in this session is no longer cached and will be offline after a reload\.$/,
    );
  });
});
