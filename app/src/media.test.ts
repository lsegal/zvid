import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { CubeParseError } from "./fx/effects/lut/cube.ts";
import {
  buildFallbackMediaItem,
  createMediaId,
  describeEffectMediaImport,
  imageThumbnailUrl,
  inferMediaKind,
  isEffectMedia,
  isImageMedia,
  isImageMimeType,
  isSvgMedia,
  type MediaItem,
  mediaBlobSource,
  probeImageUrl,
  probeMediaBlob,
  probeMediaUrlDuration,
  rejectMalformedLuts,
  SVG_MIME_TYPE,
  showsPicture,
  toShareableMediaItem,
  withMediaType,
} from "./media.ts";

describe("image media", () => {
  it("treats SVG and raster image files as images", () => {
    assert.equal(inferMediaKind("Logo.SVG"), "image");
    for (const name of ["a.jpg", "a.JPEG", "a.png", "a.webp", "a.gif"]) {
      assert.equal(inferMediaKind(name), "image", name);
    }
    assert.equal(inferMediaKind("spinner.json"), "image");
    assert.equal(inferMediaKind("spinner.lottie"), "image");
    assert.equal(inferMediaKind("take.mov"), "video");
    assert.equal(inferMediaKind("mix.wav"), "audio");
    assert.equal(inferMediaKind("voice.opus"), "audio");
    assert.equal(inferMediaKind("voice.OGG"), "audio");
    assert.equal(inferMediaKind("take.webm"), "video");
    assert.equal(isImageMedia({ kind: "image" }), true);
    assert.equal(isImageMedia({ kind: "video" }), false);
  });

  it("shows an image as its thumbnail, and a Lottie's drawn frame", () => {
    const image = { previewUrl: "blob:image", thumbnailUrl: "blob:image" };
    assert.equal(imageThumbnailUrl({ ...image, name: "a.png" }), "blob:image");
    assert.equal(
      imageThumbnailUrl({
        name: "spinner.json",
        previewUrl: "blob:json",
        thumbnailUrl: "blob:frame",
      }),
      "blob:frame",
    );
    assert.equal(
      imageThumbnailUrl({ name: "spinner.json", previewUrl: "blob:json" }),
      undefined,
    );
  });

  it("makes clips of images but not of LUTs", () => {
    assert.equal(isEffectMedia({ kind: "image" }), false);
    assert.equal(isEffectMedia({ kind: "lut" }), true);
  });

  it("masks Custom shapes with SVG images only", () => {
    assert.equal(isSvgMedia({ kind: "image", name: "logo.svg" }), true);
    assert.equal(isSvgMedia({ kind: "image", name: "photo.png" }), false);
    assert.equal(isSvgMedia({ kind: "video", name: "take.svg" }), false);
  });

  it("opens a session's SVG as an image with no picture or sound", () => {
    const item = buildFallbackMediaItem(
      {
        id: "s",
        name: "logo.svg",
        path: "/art/logo.svg",
        url: "",
        exists: false,
      },
      { color: "#000", accent: "#fff" },
    );
    assert.equal(item.kind, "image");
    assert.equal(item.hasVideo, false);
    assert.equal(item.hasAudio, false);
    assert.equal(item.availability, "offline");
  });

  it("types an SVG blob read back without its MIME type", async () => {
    const untyped = new Blob(["<svg/>"]);
    const typed = withMediaType(untyped, "logo.svg");
    assert.equal(typed.type, SVG_MIME_TYPE);
    assert.equal(await typed.text(), "<svg/>");
    assert.equal(mediaBlobSource(typed), untyped);
    const already = new Blob(["<svg/>"], { type: SVG_MIME_TYPE });
    assert.equal(withMediaType(already, "logo.svg"), already);
    assert.equal(withMediaType(untyped, "take.mov"), untyped);
  });

  it("types raster images by their extension", () => {
    const untyped = new Blob(["GIF89a"]);
    assert.equal(withMediaType(untyped, "loop.GIF").type, "image/gif");
    assert.equal(withMediaType(untyped, "photo.jpeg").type, "image/jpeg");
    assert.equal(withMediaType(untyped, "still.webp").type, "image/webp");
  });
});

const FakeMediaError = {
  MEDIA_ERR_ABORTED: 1,
  MEDIA_ERR_NETWORK: 2,
  MEDIA_ERR_DECODE: 3,
  MEDIA_ERR_SRC_NOT_SUPPORTED: 4,
};

class FakeMediaElement {
  tagName: string;
  calls: string[] = [];
  listeners = new Map<string, Set<() => void>>();
  preload = "";
  duration = Number.NaN;
  currentTime = 0;
  error: { code: number } | null = null;
  #src = "";

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get src() {
    return this.#src;
  }

  set src(value: string) {
    this.#src = value;
    this.calls.push(`src:${value}`);
  }

  removeAttribute(name: string) {
    this.calls.push(`removeAttribute:${name}`);
    if (name === "src") {
      this.#src = "";
    }
  }

  load() {
    this.calls.push("load");
  }

  addEventListener(type: string, listener: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }

  listenerCount() {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }
}

class FakeVideoElement extends FakeMediaElement {
  videoWidth = 0;
  videoHeight = 0;
}

class FakeImage {
  static last: FakeImage | undefined;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  src = "";

  constructor() {
    FakeImage.last = this;
  }
}

type Timer = { callback: () => void; cleared: boolean };

// Browser globals media.ts reads, installed per test and restored after.
function installBrowserFakes() {
  const elements: FakeMediaElement[] = [];
  const timers: Timer[] = [];
  const created: string[] = [];
  const revoked: string[] = [];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals: Record<string, unknown> = {
    MediaError: FakeMediaError,
    HTMLVideoElement: FakeVideoElement,
    Image: FakeImage,
    document: {
      createElement(tagName: string) {
        const element =
          tagName === "video"
            ? new FakeVideoElement(tagName)
            : new FakeMediaElement(tagName);
        elements.push(element);
        return element;
      },
    },
    window: {
      setTimeout(callback: () => void) {
        timers.push({ callback, cleared: false });
        return timers.length;
      },
      clearTimeout(id: number) {
        const timer = timers[id - 1];
        if (timer) {
          timer.cleared = true;
        }
      },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  }
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const url = `blob:fake-${created.length}`;
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  FakeImage.last = undefined;
  return {
    elements,
    timers,
    created,
    revoked,
    // Runs every timer still pending, as if the probe timeout passed.
    fireTimers() {
      for (const timer of timers) {
        if (!timer.cleared) {
          timer.callback();
        }
      }
    },
    restore() {
      for (const [name, descriptor] of saved) {
        if (descriptor) {
          Object.defineProperty(globalThis, name, descriptor);
        } else {
          delete (globalThis as Record<string, unknown>)[name];
        }
      }
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    },
  };
}

type BrowserFakes = ReturnType<typeof installBrowserFakes>;

const MEDIA_BLOB = new Blob(["media bytes"]);
const INVERT_CUBE = `LUT_3D_SIZE 2
1 1 1
0 1 1
1 0 1
0 0 1
1 1 0
0 1 0
1 0 0
0 0 0
`;

describe("probeMediaBlob", () => {
  let fakes: BrowserFakes;
  beforeEach(() => {
    fakes = installBrowserFakes();
  });
  afterEach(() => {
    fakes.restore();
  });

  it("rejects an empty file before loading it", async () => {
    await assert.rejects(probeMediaBlob(new Blob([]), "video"), {
      message: "File is empty",
    });
    assert.equal(fakes.elements.length, 0);
  });

  it("parses a LUT's text and reports no duration", async () => {
    assert.deepEqual(await probeMediaBlob(new Blob([INVERT_CUBE]), "lut"), {
      durationSeconds: 0,
    });
    await assert.rejects(
      probeMediaBlob(new Blob(["LUT_1D_SIZE 2"]), "lut"),
      CubeParseError,
    );
  });

  it("reads an image's natural size and releases its URL", async () => {
    const probe = probeMediaBlob(MEDIA_BLOB, "image");
    const image = FakeImage.last;
    assert.ok(image);
    assert.equal(image.src, "blob:fake-0");
    image.naturalWidth = 640;
    image.naturalHeight = 360;
    image.onload?.();
    assert.deepEqual(await probe, {
      durationSeconds: 0,
      width: 640,
      height: 360,
    });
    assert.deepEqual(fakes.revoked, ["blob:fake-0"]);
  });

  it("releases an image's URL when it fails to decode", async () => {
    const probe = probeMediaBlob(MEDIA_BLOB, "image");
    FakeImage.last?.onerror?.();
    await assert.rejects(probe, {
      message: "Not an image or unsupported format",
    });
    assert.deepEqual(fakes.revoked, ["blob:fake-0"]);
  });

  it("reads a video's duration and size, then releases it", async () => {
    const probe = probeMediaBlob(MEDIA_BLOB, "video");
    const [element] = fakes.elements as FakeVideoElement[];
    assert.ok(element instanceof FakeVideoElement);
    assert.equal(element.preload, "metadata");
    assert.equal(element.src, "blob:fake-0");
    element.duration = 12.5;
    element.videoWidth = 1920;
    element.videoHeight = 1080;
    element.dispatch("loadedmetadata");
    assert.deepEqual(await probe, {
      durationSeconds: 12.5,
      width: 1920,
      height: 1080,
    });
    assert.equal(element.listenerCount(), 0);
    assert.equal(element.src, "");
    assert.deepEqual(element.calls.slice(-2), ["removeAttribute:src", "load"]);
    assert.deepEqual(fakes.revoked, ["blob:fake-0"]);
    assert.equal(fakes.timers[0]?.cleared, true);
  });

  it("reports no size for audio or a video with no picture", async () => {
    const audio = probeMediaBlob(MEDIA_BLOB, "audio");
    const [audioElement] = fakes.elements;
    assert.ok(audioElement);
    assert.equal(audioElement.tagName, "audio");
    audioElement.duration = Number.POSITIVE_INFINITY;
    audioElement.dispatch("loadedmetadata");
    assert.deepEqual(await audio, {
      durationSeconds: 0,
      width: undefined,
      height: undefined,
    });

    const video = probeMediaBlob(MEDIA_BLOB, "video");
    const videoElement = fakes.elements[1] as FakeVideoElement;
    videoElement.duration = -1;
    videoElement.videoWidth = 320;
    videoElement.dispatch("loadedmetadata");
    assert.deepEqual(await video, {
      durationSeconds: 0,
      width: undefined,
      height: undefined,
    });
  });

  it("explains each media error code", async () => {
    const cases: [number | null, string][] = [
      [
        FakeMediaError.MEDIA_ERR_DECODE,
        "File is corrupt or could not be decoded",
      ],
      [
        FakeMediaError.MEDIA_ERR_SRC_NOT_SUPPORTED,
        "Not a media file or unsupported codec",
      ],
      [FakeMediaError.MEDIA_ERR_NETWORK, "File could not be read"],
      [FakeMediaError.MEDIA_ERR_ABORTED, "Loading was aborted"],
      [99, "File could not be loaded"],
      [null, "File could not be loaded"],
    ];
    for (const [code, message] of cases) {
      const probe = probeMediaBlob(MEDIA_BLOB, "video");
      const element = fakes.elements.at(-1);
      assert.ok(element);
      element.error = code === null ? null : { code };
      element.dispatch("error");
      await assert.rejects(probe, { message });
      assert.equal(element.listenerCount(), 0);
    }
    assert.equal(fakes.revoked.length, cases.length);
  });

  it("times out a file that never loads", async () => {
    const probe = probeMediaBlob(MEDIA_BLOB, "audio");
    fakes.fireTimers();
    await assert.rejects(probe, { message: "Timed out loading media" });
    assert.deepEqual(fakes.revoked, ["blob:fake-0"]);
  });

  it("ignores events that arrive after it settles", async () => {
    const probe = probeMediaBlob(MEDIA_BLOB, "video");
    const [element] = fakes.elements;
    assert.ok(element);
    // Capture the listeners before cleanup removes them, as a browser that
    // already queued the events would still deliver them.
    const queued = [...element.listeners.values()].flatMap((set) => [...set]);
    element.duration = 3;
    element.dispatch("loadedmetadata");
    assert.deepEqual(await probe, {
      durationSeconds: 3,
      width: undefined,
      height: undefined,
    });
    for (const listener of queued) {
      listener();
    }
    fakes.timers[0]?.callback();
    assert.deepEqual(fakes.revoked, ["blob:fake-0"]);
  });
});

describe("probeImageUrl", () => {
  let fakes: BrowserFakes;
  beforeEach(() => {
    fakes = installBrowserFakes();
  });
  afterEach(() => {
    fakes.restore();
  });

  it("leaves an unknown natural size undefined", async () => {
    const probe = probeImageUrl("/art/logo.svg");
    const image = FakeImage.last;
    assert.ok(image);
    assert.equal(image.src, "/art/logo.svg");
    image.onload?.();
    assert.deepEqual(await probe, { width: undefined, height: undefined });
    assert.equal(fakes.timers[0]?.cleared, true);
  });

  it("times out an image that never loads", async () => {
    const probe = probeImageUrl("/art/slow.png");
    fakes.fireTimers();
    await assert.rejects(probe, { message: "Timed out loading media" });
  });
});

describe("probeMediaUrlDuration", () => {
  let fakes: BrowserFakes;
  beforeEach(() => {
    fakes = installBrowserFakes();
  });
  afterEach(() => {
    fakes.restore();
  });

  it("resolves a finite duration and releases the element", async () => {
    const probe = probeMediaUrlDuration("/media/take.mp4", "video");
    const [element] = fakes.elements;
    assert.ok(element);
    assert.equal(element.preload, "metadata");
    assert.equal(element.src, "/media/take.mp4");
    element.duration = 4.25;
    element.dispatch("loadedmetadata");
    assert.equal(await probe, 4.25);
    assert.equal(element.listenerCount(), 0);
    assert.deepEqual(element.calls.slice(-2), ["removeAttribute:src", "load"]);
    assert.equal(fakes.timers[0]?.cleared, true);
  });

  it("seeks an endless stream to its end to learn its length", async () => {
    const probe = probeMediaUrlDuration("blob:recording", "audio");
    const [element] = fakes.elements;
    assert.ok(element);
    element.duration = Number.POSITIVE_INFINITY;
    element.dispatch("loadedmetadata");
    assert.equal(element.currentTime, Number.MAX_SAFE_INTEGER);
    assert.equal(element.listenerCount(), 3);
    element.duration = 7;
    element.dispatch("durationchange");
    assert.equal(await probe, 7);
  });

  it("waits through a missing duration and clamps a negative one", async () => {
    const probe = probeMediaUrlDuration("/media/odd.mp4", "video");
    const [element] = fakes.elements;
    assert.ok(element);
    element.dispatch("loadedmetadata");
    assert.equal(element.currentTime, 0);
    element.duration = -2;
    element.dispatch("durationchange");
    assert.equal(await probe, 0);
  });

  it("resolves 0 on an error or a timeout", async () => {
    const failed = probeMediaUrlDuration("/media/broken.mp4", "video");
    fakes.elements[0]?.dispatch("error");
    assert.equal(await failed, 0);

    const slow = probeMediaUrlDuration("/media/slow.mp3", "audio");
    fakes.timers[1]?.callback();
    assert.equal(await slow, 0);
    assert.equal(fakes.elements[1]?.listenerCount(), 0);
  });
});

function lutItem(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: overrides.name ?? "look.cube",
    name: "look.cube",
    kind: "lut",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: false,
    color: "#000",
    accent: "#fff",
    previewUrl: "",
    availability: "ready",
    ...overrides,
  };
}

describe("LUT imports", () => {
  let fakes: BrowserFakes;
  beforeEach(() => {
    fakes = installBrowserFakes();
  });
  afterEach(() => {
    fakes.restore();
  });

  it("skips malformed LUTs, names them, and frees their blob URLs", () => {
    const good = lutItem({ name: "good.cube", previewUrl: "blob:good" });
    const bad = lutItem({
      name: "bad.cube",
      previewUrl: "blob:bad",
      lastError: "Line 1: expected 3 numbers.",
    });
    const remote = lutItem({
      name: "remote.cube",
      previewUrl: "/media/remote.cube",
      lastError: "Missing LUT_3D_SIZE.",
    });
    const video = lutItem({
      name: "take.mov",
      kind: "video",
      lastError: "Not a media file or unsupported codec",
    });
    const { accepted, message } = rejectMalformedLuts([
      good,
      bad,
      remote,
      video,
    ]);
    assert.deepEqual(accepted, [good, video]);
    assert.equal(
      message,
      "Skipped bad.cube (Line 1: expected 3 numbers.), remote.cube (Missing LUT_3D_SIZE.).",
    );
    assert.deepEqual(fakes.revoked, ["blob:bad"]);
  });

  it("has no message when every LUT is well formed", () => {
    const items = [lutItem({})];
    const { accepted, message } = rejectMalformedLuts(items);
    assert.deepEqual(accepted, items);
    assert.equal(message, undefined);
  });

  it("describes how many LUTs an effect-only import added", () => {
    assert.equal(
      describeEffectMediaImport([lutItem({})]),
      "Imported 1 LUT for the LUT effect.",
    );
    assert.equal(
      describeEffectMediaImport([
        lutItem({ name: "a.cube" }),
        lutItem({ name: "b.cube" }),
        lutItem({ name: "c.png", kind: "image" }),
      ]),
      "Imported 2 LUTs for the LUT effect.",
    );
    assert.equal(
      describeEffectMediaImport([lutItem({ kind: "image", name: "c.png" })]),
      "",
    );
  });
});

describe("media helpers", () => {
  it("recognizes the image MIME types the app imports", () => {
    assert.equal(isImageMimeType("image/png"), true);
    assert.equal(isImageMimeType(SVG_MIME_TYPE), true);
    assert.equal(isImageMimeType("video/mp4"), false);
  });

  it("shows a picture for video and images only", () => {
    assert.equal(showsPicture({ kind: "video", hasVideo: true }), true);
    assert.equal(showsPicture({ kind: "image", hasVideo: false }), true);
    assert.equal(showsPicture({ kind: "audio", hasVideo: false }), false);
  });

  it("identifies a file by its name, size, and modification time", () => {
    const file = new File(["abc"], "take.mov", { lastModified: 42 });
    assert.equal(createMediaId(file), "take.mov:3:42");
  });

  it("treats .cube files as LUTs", () => {
    assert.equal(inferMediaKind("Film.CUBE"), "lut");
  });

  it("strips local-only URLs and errors before sharing", () => {
    const local = lutItem({
      kind: "video",
      name: "take.mov",
      previewUrl: "blob:take",
      thumbnailUrl: "blob:thumb",
      lastError: "File could not be read",
      availability: "ready",
    });
    const shared = toShareableMediaItem(local);
    assert.equal(shared.previewUrl, "");
    assert.equal(shared.thumbnailUrl, undefined);
    assert.equal(shared.availability, "offline");
    assert.equal("lastError" in shared, false);
    assert.equal(
      toShareableMediaItem(lutItem({ previewUrl: "/media/look.cube" }))
        .thumbnailUrl,
      undefined,
    );

    for (const url of [
      "/media/take.mov",
      "http://host/take.mov",
      "https://host/take.mov",
    ]) {
      const remote = toShareableMediaItem(
        lutItem({
          previewUrl: url,
          thumbnailUrl: url,
          availability: "offline",
        }),
      );
      assert.equal(remote.previewUrl, url);
      assert.equal(remote.thumbnailUrl, url);
      assert.equal(remote.availability, "ready");
    }
  });

  it("never shares a URL that names this machine's files", () => {
    for (const url of [
      "blob:take",
      "asset://localhost/Users/me/take.mov",
      "file:///Users/me/take.mov",
      "http://asset.localhost/C:/Users/me/take.mov",
      "https://ASSET.localhost/C:/Users/me/take.mov",
      "//asset.localhost/C:/Users/me/take.mov",
      "/\\asset.localhost/C:/Users/me/take.mov",
      "x",
    ]) {
      const shared = toShareableMediaItem(
        lutItem({ previewUrl: url, thumbnailUrl: url }),
      );
      assert.equal(shared.previewUrl, "", url);
      assert.equal(shared.thumbnailUrl, undefined, url);
      assert.equal(shared.availability, "offline", url);
    }
  });

  it("hydrates a session's existing media from its shareable URL", () => {
    const palette = { color: "#123", accent: "#456" };
    const video = buildFallbackMediaItem(
      {
        id: "v",
        name: "take.mov",
        path: "/clips/take.mov",
        url: "/media/take.mov",
        exists: true,
      },
      palette,
    );
    assert.equal(video.kind, "video");
    assert.equal(video.hasVideo, true);
    assert.equal(video.previewUrl, "/media/take.mov");
    assert.equal(video.availability, "hydrating");
    assert.equal(video.color, "#123");

    const audio = buildFallbackMediaItem(
      {
        id: "a",
        name: "mix.wav",
        path: "/mix.wav",
        url: "blob:mix",
        exists: true,
      },
      palette,
    );
    assert.equal(audio.hasAudio, true);
    assert.equal(audio.previewUrl, "");
    assert.equal(audio.availability, "hydrating");
  });
});
