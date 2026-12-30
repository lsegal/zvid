import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { basename, createToMediaRef } from "./tauri-media-ref.ts";

describe("basename", () => {
  it("takes the last segment of POSIX and Windows paths", () => {
    assert.equal(basename("/Users/me/clips/take 1.mov"), "take 1.mov");
    assert.equal(basename("C:\\Videos\\intro.mp4"), "intro.mp4");
    assert.equal(basename("D:\\mixed/dir\\song.wav"), "song.wav");
  });

  it("ignores trailing separators", () => {
    assert.equal(basename("/Users/me/clips/"), "clips");
    assert.equal(basename("C:\\Videos\\\\"), "Videos");
  });

  it("returns the input when it has no segments", () => {
    assert.equal(basename("clip.webm"), "clip.webm");
    assert.equal(basename("/"), "/");
    assert.equal(basename(""), "");
  });
});

describe("createToMediaRef", () => {
  it("builds an existing media ref whose url comes from convertFileSrc", () => {
    const converted: string[] = [];
    const toMediaRef = createToMediaRef((path) => {
      converted.push(path);
      return `asset://localhost/${encodeURIComponent(path)}`;
    });

    const ref = toMediaRef("/Users/me/clips/take 1.mov");

    assert.deepEqual(converted, ["/Users/me/clips/take 1.mov"]);
    assert.equal(ref.path, "/Users/me/clips/take 1.mov");
    assert.equal(ref.name, "take 1.mov");
    assert.equal(
      ref.url,
      "asset://localhost/%2FUsers%2Fme%2Fclips%2Ftake%201.mov",
    );
    assert.equal(ref.exists, true);
    assert.match(ref.id, /^[0-9a-f]+-take 1\.mov$/);
  });

  it("derives the id from a 32-bit rolling hash of the full path", () => {
    const toMediaRef = createToMediaRef((path) => path);

    // "a" hashes to 0x61; "ab" to 97 * 31 + 98 = 3105 = 0xc21.
    assert.equal(toMediaRef("a").id, "61-a");
    assert.equal(toMediaRef("ab").id, "c21-ab");
    assert.equal(toMediaRef("").id, "0-");
  });

  it("keeps the hash unsigned for long paths", () => {
    const toMediaRef = createToMediaRef((path) => path);
    const path = `/${"very-long-directory-name/".repeat(40)}clip.mp4`;

    const [hash] = toMediaRef(path).id.split("-");

    assert.match(hash, /^[0-9a-f]{1,8}$/);
    assert.ok(Number.parseInt(hash, 16) <= 0xffffffff);
  });

  it("gives the same file the same id and same-named files different ids", () => {
    const toMediaRef = createToMediaRef((path) => path);

    const first = toMediaRef("/a/intro.mp4");
    const again = toMediaRef("/a/intro.mp4");
    const other = toMediaRef("/b/intro.mp4");

    assert.equal(first.id, again.id);
    assert.notEqual(first.id, other.id);
    assert.equal(first.name, other.name);
    assert.ok(other.id.endsWith("-intro.mp4"));
  });
});
