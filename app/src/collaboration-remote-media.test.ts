import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeRemoteMediaItems } from "./collaboration-remote-media.ts";
import type { MediaItem } from "./media.ts";

function mediaItem(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: "x",
    name: "a.mp4",
    kind: "video",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: true,
    color: "#000",
    accent: "#fff",
    previewUrl: "",
    availability: "offline",
    ...overrides,
  };
}

describe("sanitizeRemoteMediaItems", () => {
  it("drops a path a peer gives media this machine doesn't have", () => {
    // The attack in #2359: a peer names a secret file as new media, so
    // hydrating it would read the file and serve it back to the peer.
    const [item] = sanitizeRemoteMediaItems(
      [
        mediaItem({
          sourcePath: "/Users/victim/.ssh/id_ed25519",
          previewUrl: "x",
        }),
      ],
      [],
    );
    assert.equal("sourcePath" in item, false);
    assert.equal(item.previewUrl, "");
    assert.equal(item.availability, "offline");
  });

  it("keeps this machine's own path when a peer changes it", () => {
    const local = mediaItem({ id: "m", sourcePath: "/Users/me/take.mov" });
    const [kept, dropped] = sanitizeRemoteMediaItems(
      [
        mediaItem({ id: "m", sourcePath: "/Users/me/.aws/credentials" }),
        mediaItem({ id: "n", sourcePath: "/Users/me/take.mov" }),
      ],
      [local],
    );
    assert.equal(kept.sourcePath, "/Users/me/take.mov");
    assert.equal("sourcePath" in dropped, false);

    // A peer echoing state without this machine's paths doesn't erase them.
    const [echoed] = sanitizeRemoteMediaItems(
      [mediaItem({ id: "m" })],
      [local],
    );
    assert.equal(echoed.sourcePath, "/Users/me/take.mov");

    // Media this machine has without a path stays without one.
    const [pathless] = sanitizeRemoteMediaItems(
      [mediaItem({ id: "m", sourcePath: "C:/Windows/win.ini" })],
      [mediaItem({ id: "m" })],
    );
    assert.equal("sourcePath" in pathless, false);
  });

  it("keeps a bundled sample's path, as the manifest gives it", () => {
    const [sample, disguised] = sanitizeRemoteMediaItems(
      [
        mediaItem({
          id: "s",
          sourcePath: "zvid-sample://opening-v2/orbit.mp4",
        }),
        mediaItem({
          id: "t",
          sourcePath: "/Users/me/zvid-sample:/opening-v2/orbit.mp4",
        }),
      ],
      [],
    );
    assert.equal(sample.sourcePath, "zvid-sample://opening-v2/orbit.mp4");
    assert.equal(disguised.sourcePath, "zvid-sample://opening-v2/orbit.mp4");
  });

  it("drops URLs that name this machine's files and keeps shareable ones", () => {
    const [local, shared] = sanitizeRemoteMediaItems(
      [
        mediaItem({
          id: "a",
          previewUrl: "http://asset.localhost/C:/Users/me/.ssh/id_rsa",
          thumbnailUrl: "asset://localhost/Users/me/secret.png",
          availability: "ready",
        }),
        mediaItem({
          id: "b",
          previewUrl: "https://cdn.example/take.mov",
          thumbnailUrl: "/media/take.png",
          availability: "ready",
        }),
      ],
      [],
    );
    assert.equal(local.previewUrl, "");
    assert.equal("thumbnailUrl" in local, false);
    assert.equal(local.availability, "offline");
    assert.equal(shared.previewUrl, "https://cdn.example/take.mov");
    assert.equal(shared.thumbnailUrl, "/media/take.png");
    assert.equal(shared.availability, "ready");
  });

  it("survives a peer sending non-string URLs", () => {
    const [item] = sanitizeRemoteMediaItems(
      [
        mediaItem({
          previewUrl: 42 as unknown as string,
          thumbnailUrl: {} as unknown as string,
          availability: "ready",
        }),
      ],
      [],
    );
    assert.equal(item.previewUrl, "");
    assert.equal(item.availability, "offline");
  });
});
