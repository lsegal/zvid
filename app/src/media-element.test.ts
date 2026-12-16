import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { listenForVideoFrames, releaseMediaElement } from "./media-element.ts";

class FakeMediaElement {
  calls: string[] = [];
  listeners = new Map<string, Set<() => void>>();
  src: string | null = "clip.mp4";

  pause() {
    this.calls.push("pause");
  }

  removeAttribute(name: string) {
    this.calls.push(`removeAttribute:${name}`);
    if (name === "src") {
      this.src = null;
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
    for (const listener of this.listeners.get(type) ?? []) {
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

class FakeVideoElement extends FakeMediaElement {}

const asMedia = (element: FakeMediaElement) =>
  element as unknown as HTMLMediaElement;

describe("releaseMediaElement", () => {
  it("pauses, drops the source, then reloads so the browser frees the media", () => {
    const element = new FakeMediaElement();

    releaseMediaElement(asMedia(element));

    assert.deepEqual(element.calls, [
      "pause",
      "removeAttribute:src",
      "load",
    ]);
    assert.equal(element.src, null);
  });
});

describe("listenForVideoFrames", () => {
  const globals = globalThis as { HTMLVideoElement?: unknown };
  let originalVideoElement: unknown;

  beforeEach(() => {
    originalVideoElement = globals.HTMLVideoElement;
    globals.HTMLVideoElement = FakeVideoElement;
  });

  afterEach(() => {
    globals.HTMLVideoElement = originalVideoElement;
  });

  it("calls onFrame when a video seeks or loads data", () => {
    const video = new FakeVideoElement();
    let frames = 0;

    listenForVideoFrames([asMedia(video)], () => {
      frames += 1;
    });
    video.dispatch("seeked");
    video.dispatch("loadeddata");

    assert.equal(frames, 2);
  });

  it("ignores audio and other non-video media elements", () => {
    const audio = new FakeMediaElement();
    let frames = 0;

    listenForVideoFrames([asMedia(audio)], () => {
      frames += 1;
    });
    audio.dispatch("seeked");
    audio.dispatch("loadeddata");

    assert.equal(frames, 0);
    assert.equal(audio.listenerCount(), 0);
  });

  it("listens to every video in any iterable", () => {
    const first = new FakeVideoElement();
    const second = new FakeVideoElement();
    const audio = new FakeMediaElement();
    let frames = 0;

    listenForVideoFrames(
      new Set([asMedia(first), asMedia(audio), asMedia(second)]),
      () => {
        frames += 1;
      },
    );
    first.dispatch("loadeddata");
    second.dispatch("seeked");

    assert.equal(frames, 2);
  });

  it("removes every listener when the returned function runs", () => {
    const first = new FakeVideoElement();
    const second = new FakeVideoElement();
    let frames = 0;

    const stop = listenForVideoFrames([asMedia(first), asMedia(second)], () => {
      frames += 1;
    });
    assert.equal(first.listenerCount(), 2);
    assert.equal(second.listenerCount(), 2);

    stop();
    first.dispatch("seeked");
    first.dispatch("loadeddata");
    second.dispatch("seeked");
    second.dispatch("loadeddata");

    assert.equal(frames, 0);
    assert.equal(first.listenerCount(), 0);
    assert.equal(second.listenerCount(), 0);
  });

  it("returns a no-op stop function when there are no videos", () => {
    const stop = listenForVideoFrames([], () => {
      assert.fail("onFrame should not run");
    });

    assert.doesNotThrow(stop);
  });
});
