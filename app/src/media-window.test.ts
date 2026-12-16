import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { ArrangementClip, MediaItem } from "./composition-active-clips.ts";
import type { ActiveClipTiming } from "./composition-clip-timing.ts";
import {
  drawnClipOf,
  MEDIA_RELEASE_SECONDS,
  MediaElementPool,
  type MediaPreload,
  mediaWindowAt,
} from "./media-window.ts";

// At 60 BPM a quarter note lasts a second, so clip times read as seconds.
const BPM = 60;

function media(id: string, kind: MediaItem["kind"] = "video"): MediaItem {
  return {
    id,
    name: id,
    kind,
    durationSeconds: 60,
    hasAudio: true,
    hasVideo: kind === "video",
    previewUrl: `/${id}`,
  };
}

function clip(
  id: string,
  startSeconds: number,
  durationSeconds: number,
  extra: Partial<ArrangementClip> = {},
): ArrangementClip {
  return {
    id,
    sourceTrackId: "",
    laneId: "1",
    label: id,
    mediaPath: "",
    mediaId: id,
    startQ: startSeconds,
    durationSeconds,
    trimStartSeconds: 0,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: durationSeconds,
    tint: "#000",
    accent: "#fff",
    ...extra,
  };
}

function windowAt(
  clips: ArrangementClip[],
  items: MediaItem[],
  seconds: number,
  mixerPlays?: (clip: ArrangementClip) => boolean,
) {
  const mediaById = new Map(items.map((item) => [item.id, item]));
  return Object.fromEntries(
    mediaWindowAt(clips, mediaById, seconds, BPM, mixerPlays),
  );
}

describe("mediaWindowAt", () => {
  const items = [media("a"), media("b"), media("song", "audio"), media("idle")];
  const clips = [clip("a", 0, 4), clip("b", 20, 4), clip("song", 0, 30)];

  it("leaves out media that isn't on the timeline and audio-only media", () => {
    assert.deepEqual(windowAt(clips, items, 1), { a: "auto" });
  });

  it("loads only the metadata of a clip coming up, then buffers it just before it starts", () => {
    assert.deepEqual(windowAt(clips, items, 14), {});
    assert.deepEqual(windowAt(clips, items, 16), { b: "metadata" });
    assert.deepEqual(windowAt(clips, items, 19), { b: "auto" });
  });

  it("releases media a while after its clip ends", () => {
    assert.deepEqual(windowAt(clips, items, 5), { a: "metadata" });
    assert.deepEqual(windowAt(clips, items, 7.5), {});
  });

  it("buffers media one of whose clips plays even when another is only near", () => {
    const twice = [clip("a", 0, 4), clip("a2", 6, 4, { mediaId: "a" })];
    assert.deepEqual(windowAt(twice, items, 3), { a: "auto" });
    assert.deepEqual(windowAt(twice.toReversed(), items, 3), { a: "auto" });
  });

  it("makes no element for fill, text or FX clips", () => {
    const generated = (["fill", "text", "fx"] as const).map((kind) =>
      clip(kind, 0, 4, { kind, mediaId: undefined }),
    );
    assert.deepEqual(windowAt(generated, items, 1), {});
  });

  it("makes no element for a clip the mixer plays from a video element of its own", () => {
    const twice = [clip("a", 0, 4), clip("a2", 3, 4, { mediaId: "a" })];
    const mixerPlays = (candidate: ArrangementClip) => candidate.id === "a";
    assert.deepEqual(windowAt(twice, items, 1, mixerPlays), {
      a: "metadata",
    });
    assert.deepEqual(windowAt(clips, items, 1, mixerPlays), {});
  });

  it("buffers video a Transition holds on a frame, even far from its clip", () => {
    const mediaById = new Map(items.map((item) => [item.id, item]));
    const timings: Pick<ActiveClipTiming, "held" | "media">[] = [
      { held: true, media: media("idle") },
      { media: media("b") },
      { held: true, media: media("song", "audio") },
      { held: true, media: { ...media("unready"), previewUrl: "" } },
    ];
    assert.deepEqual(
      Object.fromEntries(
        mediaWindowAt(clips, mediaById, 5, BPM, undefined, timings),
      ),
      { idle: "auto", a: "metadata" },
    );
    // A clip only near the playhead never lowers a held media's full load.
    const heldA = [{ held: true as const, media: media("a") }];
    assert.deepEqual(
      Object.fromEntries(
        mediaWindowAt(clips, mediaById, 5, BPM, undefined, heldA),
      ),
      { a: "auto" },
    );
  });

  it("places a drawn clip on the timeline in seconds, as the mixer does", () => {
    assert.equal(drawnClipOf(clip("b", 20, 4), 120).startSeconds, 10);
  });
});

// A stand-in for a <video> element that records how the pool sets it up and
// releases it; `src` reflects into the attribute as it does in a browser.
class FakeVideo {
  crossOrigin: string | null = null;
  playsInline = false;
  muted = false;
  preload = "";
  readonly calls: string[] = [];
  private attributes = new Map<string, string>();

  get src() {
    return this.attributes.get("src") ?? "";
  }

  set src(value: string) {
    this.calls.push(`src ${value}`);
    this.attributes.set("src", value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.calls.push(`remove ${name}`);
    this.attributes.delete(name);
  }

  pause() {
    this.calls.push("pause");
  }

  load() {
    this.calls.push("load");
  }
}

describe("MediaElementPool", () => {
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  let created: FakeVideo[] = [];

  beforeEach(() => {
    created = [];
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        createElement(tag: string) {
          assert.equal(tag, "video");
          const video = new FakeVideo();
          created.push(video);
          return video;
        },
      },
    });
  });

  afterEach(() => {
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
  });

  const fake = (element: HTMLMediaElement | undefined) =>
    element as unknown as FakeVideo;
  const windowOf = (...entries: [string, MediaPreload][]) => new Map(entries);
  const byId = (...items: MediaItem[]) =>
    new Map(items.map((item) => [item.id, item]));

  it("makes a muted, inline, cross-origin element loading only metadata", () => {
    const pool = new MediaElementPool();

    assert.equal(pool.ensure("a", media("a"), "metadata"), true);

    const video = fake(pool.elements.get("a"));
    assert.equal(created.length, 1);
    assert.equal(video, created[0]);
    assert.equal(video.crossOrigin, "anonymous");
    assert.equal(video.playsInline, true);
    assert.equal(video.muted, true);
    assert.equal(video.preload, "metadata");
    assert.equal(video.getAttribute("src"), "/a");
    assert.equal(pool.mediaIdOf("a"), "a");
    assert.equal(pool.mediaIdOf("missing"), undefined);
  });

  it("reuses an element, upgrading to a full load but never downgrading", () => {
    const pool = new MediaElementPool();
    pool.ensure("a", media("a"), "metadata");
    const video = fake(pool.elements.get("a"));

    assert.equal(pool.ensure("a", media("a"), "auto"), false);
    assert.equal(video.preload, "auto");
    assert.equal(pool.ensure("a", media("a"), "metadata"), false);
    assert.equal(video.preload, "auto");
    assert.equal(created.length, 1);
    // The source was set once, when the element was made.
    assert.deepEqual(video.calls, ["src /a"]);
  });

  it("points a reused element at its media's new source", () => {
    const pool = new MediaElementPool();
    pool.ensure("a", media("a"), "auto");
    const video = fake(pool.elements.get("a"));

    pool.ensure("a", { ...media("a"), previewUrl: "/a-proxy" }, "auto");

    assert.equal(video.getAttribute("src"), "/a-proxy");
    assert.deepEqual(video.calls, ["src /a", "src /a-proxy"]);
  });

  it("keeps elements for media in the window and makes those it lacks", () => {
    const pool = new MediaElementPool();
    const items = byId(media("a"), media("b"));

    assert.equal(
      pool.sync(windowOf(["a", "metadata"], ["b", "auto"]), items),
      true,
    );
    assert.deepEqual([...pool.elements.keys()], ["a", "b"]);
    assert.equal(fake(pool.elements.get("a")).preload, "metadata");
    assert.equal(fake(pool.elements.get("b")).preload, "auto");

    // Nothing new to make or release.
    assert.equal(
      pool.sync(windowOf(["a", "auto"], ["b", "auto"]), items),
      false,
    );
    assert.equal(created.length, 2);
    assert.equal(fake(pool.elements.get("a")).preload, "auto");
  });

  it("keeps an element made under another source key while its media is in the window", () => {
    const pool = new MediaElementPool();
    pool.ensure("a#held", media("a"), "auto");

    assert.equal(pool.sync(windowOf(["a", "auto"]), byId(media("a"))), true);

    assert.deepEqual([...pool.elements.keys()], ["a#held", "a"]);
    assert.equal(pool.mediaIdOf("a#held"), "a");
    assert.equal(
      fake(pool.elements.get("a#held")).calls.includes("pause"),
      false,
    );
  });

  it("releases elements whose media left the window or the project", () => {
    const pool = new MediaElementPool();
    pool.sync(
      windowOf(["a", "auto"], ["b", "auto"]),
      byId(media("a"), media("b")),
    );
    const a = fake(pool.elements.get("a"));
    const b = fake(pool.elements.get("b"));

    // "a" leaves the window; "b" is still in it but its media was deleted.
    assert.equal(pool.sync(windowOf(["b", "auto"]), byId(media("a"))), true);

    assert.equal(pool.elements.size, 0);
    assert.equal(pool.mediaIdOf("a"), undefined);
    assert.equal(pool.mediaIdOf("b"), undefined);
    for (const video of [a, b]) {
      assert.deepEqual(video.calls.slice(-3), ["pause", "remove src", "load"]);
      assert.equal(video.getAttribute("src"), null);
    }
  });

  it("skips window media the project no longer has", () => {
    const pool = new MediaElementPool();

    assert.equal(pool.sync(windowOf(["gone", "auto"]), byId()), false);
    assert.equal(pool.elements.size, 0);
    assert.equal(created.length, 0);
  });

  it("releases a clip's element once the playhead is far enough past it", () => {
    const pool = new MediaElementPool();
    const clips = [clip("a", 10, 4)];
    const items = byId(media("a"));
    const syncAt = (seconds: number) =>
      pool.sync(mediaWindowAt(clips, items, seconds, BPM), items);

    assert.equal(syncAt(6), true);
    assert.equal(fake(pool.elements.get("a")).preload, "metadata");
    assert.equal(syncAt(9), false);
    assert.equal(fake(pool.elements.get("a")).preload, "auto");
    assert.equal(syncAt(14 + MEDIA_RELEASE_SECONDS - 0.1), false);
    assert.equal(pool.elements.has("a"), true);
    assert.equal(syncAt(14 + MEDIA_RELEASE_SECONDS), true);
    assert.equal(pool.elements.size, 0);
  });

  it("releases every element when cleared", () => {
    const pool = new MediaElementPool();
    pool.ensure("a", media("a"), "auto");
    pool.ensure("a#held", media("a"), "auto");
    const videos = [...pool.elements.values()].map(fake);

    pool.clear();

    assert.equal(pool.elements.size, 0);
    assert.equal(pool.mediaIdOf("a#held"), undefined);
    for (const video of videos) {
      assert.deepEqual(video.calls.slice(-3), ["pause", "remove src", "load"]);
    }
  });

  it("draws clips from the shared elements in place of its own", () => {
    const pool = new MediaElementPool();
    pool.ensure("a", media("a"), "auto");
    pool.ensure("b", media("b"), "auto");
    const own = pool.elements.get("a");
    const mixer = new FakeVideo() as unknown as HTMLMediaElement;

    assert.equal(pool.drawnWith(new Map()), pool.elements);
    const drawn = pool.drawnWith(new Map([["b", mixer]]));
    assert.notEqual(drawn, pool.elements);
    assert.equal(drawn.get("a"), own);
    assert.equal(drawn.get("b"), mixer);
    assert.equal(pool.elements.get("b") === mixer, false);
  });
});
