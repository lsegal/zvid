import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  AudioDiagnostics,
  audioDiagnosticsRequested,
  voiceDiagnostics,
} from "./audio-diagnostics.ts";

function clocked() {
  const clock = { ms: 0 };
  return { clock, diagnostics: new AudioDiagnostics(() => clock.ms) };
}

const context = (state: string) =>
  ({
    state,
    sampleRate: 48_000,
    baseLatency: 0.01,
    outputLatency: 0.02,
  }) as unknown as BaseAudioContext;

describe("audioDiagnosticsRequested", () => {
  it("takes debugAudio=1, and not its absence, 0 or false", () => {
    assert.equal(audioDiagnosticsRequested("?debugAudio=1"), true);
    assert.equal(audioDiagnosticsRequested("?x=2&debugAudio"), true);
    assert.equal(audioDiagnosticsRequested(""), false);
    assert.equal(audioDiagnosticsRequested("?debugAudio=0"), false);
    assert.equal(audioDiagnosticsRequested("?debugAudio=false"), false);
  });
});

describe("AudioDiagnostics", () => {
  it("records nothing until enabled", () => {
    const { diagnostics } = clocked();
    diagnostics.addContext("preview", context("running"));
    diagnostics.recordResync(true);
    diagnostics.recordDrift(0.1);
    const snapshot = diagnostics.snapshot();
    assert.equal(snapshot.contextCount, 0);
    assert.equal(snapshot.resyncs, 0);
    assert.deepEqual(snapshot.drift, []);
  });

  it("counts steady re-syncs and their rate over the last ten seconds", () => {
    const { clock, diagnostics } = clocked();
    diagnostics.enable();
    diagnostics.recordResync(false);
    diagnostics.recordResync(true);
    clock.ms = 15_000;
    diagnostics.recordResync(true);
    diagnostics.recordResync(true);
    clock.ms = 20_000;
    const snapshot = diagnostics.snapshot();
    assert.equal(snapshot.resyncs, 4);
    assert.equal(snapshot.steadyResyncs, 3);
    assert.equal(snapshot.steadyResyncsPerSecond, 0.2);

    diagnostics.reset();
    assert.equal(diagnostics.snapshot().steadyResyncs, 0);
    assert.equal(diagnostics.snapshot().steadyResyncsPerSecond, 0);
  });

  it("keeps the latest drift samples and the open contexts", () => {
    const { diagnostics } = clocked();
    diagnostics.enable();
    for (let sample = 0; sample < 100; sample++) {
      diagnostics.recordDrift(sample / 1000);
    }
    diagnostics.addContext("preview", context("running"));
    diagnostics.addContext("old", context("closed"));
    const snapshot = diagnostics.snapshot();
    assert.equal(snapshot.drift.length, 64);
    assert.equal(snapshot.drift.at(-1), 0.099);
    assert.equal(snapshot.contextCount, 1);
    assert.equal(snapshot.contexts[0].label, "preview");
  });

  it("lists voices until their source is removed, and reports as text", () => {
    const { diagnostics } = clocked();
    diagnostics.enable();
    const remove = diagnostics.addVoices(() => [
      { clipId: "one", kind: "buffer", playbackRate: 1, paused: false },
    ]);
    diagnostics.addContext("preview", context("running"));
    diagnostics.recordResync(true);
    const report = diagnostics.report("TestAgent/1.0");
    assert.match(report, /User agent: TestAgent\/1\.0/);
    assert.match(report, /AudioContexts: 1/);
    assert.match(report, /preview: running, 48000 Hz, base 10\.0 ms/);
    assert.match(report, /one: buffer, rate 1\.000/);
    assert.match(report, /Re-syncs: 1 \(steady playback: 1,/);
    assert.match(report, /Long tasks: not reported by this browser/);
    remove();
    assert.deepEqual(diagnostics.snapshot().voices, []);
  });
});

describe("voiceDiagnostics", () => {
  it("names each voice's kind and rate", () => {
    const element = (playbackRate: number) =>
      ({ playbackRate, paused: false }) as HTMLMediaElement;
    assert.deepEqual(
      voiceDiagnostics(
        new Map([
          [
            "a",
            { player: { element: element(1.5), video: false }, decoded: null },
          ],
          [
            "v",
            { player: { element: element(1), video: true }, decoded: null },
          ],
          ["b", { player: null, decoded: {} }],
        ]),
      ),
      [
        { clipId: "a", kind: "audio", playbackRate: 1.5, paused: false },
        { clipId: "v", kind: "video", playbackRate: 1, paused: false },
        { clipId: "b", kind: "buffer", playbackRate: 1, paused: false },
      ],
    );
  });
});

describe("AudioDiagnostics long tasks", () => {
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "PerformanceObserver",
  );
  afterEach(() => {
    if (original) {
      Object.defineProperty(globalThis, "PerformanceObserver", original);
    } else {
      delete (globalThis as { PerformanceObserver?: unknown })
        .PerformanceObserver;
    }
  });

  // A PerformanceObserver that reports the given entry types and hands
  // its callback to the test.
  function fakeObserver(supportedEntryTypes: string[] | undefined) {
    const observers: {
      callback: (list: { getEntries(): unknown[] }) => void;
      options: unknown;
    }[] = [];
    class FakeObserver {
      static supportedEntryTypes = supportedEntryTypes;
      callback: (list: { getEntries(): unknown[] }) => void;
      constructor(callback: (list: { getEntries(): unknown[] }) => void) {
        this.callback = callback;
      }
      observe(options: unknown) {
        observers.push({ callback: this.callback, options });
      }
    }
    Object.defineProperty(globalThis, "PerformanceObserver", {
      configurable: true,
      writable: true,
      value: FakeObserver,
    });
    return observers;
  }

  it("counts long tasks where the browser reports them, until reset", () => {
    const observers = fakeObserver(["longtask", "mark"]);
    const { diagnostics } = clocked();
    diagnostics.enable();
    assert.equal(observers.length, 1);
    assert.deepEqual(observers[0].options, {
      type: "longtask",
      buffered: false,
    });
    assert.equal(diagnostics.snapshot().longTasks, 0);
    observers[0].callback({ getEntries: () => [{}, {}] });
    observers[0].callback({ getEntries: () => [{}] });
    assert.equal(diagnostics.snapshot().longTasks, 3);
    assert.match(diagnostics.report("Agent"), /Long tasks: 3$/);
    diagnostics.reset();
    assert.equal(diagnostics.snapshot().longTasks, 0);
  });

  it("observes only once when enabled again", () => {
    const observers = fakeObserver(["longtask"]);
    const { clock, diagnostics } = clocked();
    diagnostics.enable();
    clock.ms = 5_000;
    diagnostics.enable();
    assert.equal(observers.length, 1);
    // The recording keeps its original start.
    assert.equal(diagnostics.snapshot().seconds, 5);
  });

  it("reports no long tasks where the browser lacks the entry type", () => {
    const observers = fakeObserver(["mark"]);
    const { diagnostics } = clocked();
    diagnostics.enable();
    assert.equal(observers.length, 0);
    assert.equal(diagnostics.snapshot().longTasks, null);
    fakeObserver(undefined);
    const other = clocked().diagnostics;
    other.enable();
    assert.equal(other.snapshot().longTasks, null);
  });
});

describe("AudioDiagnostics limits and report", () => {
  it("keeps the latest 512 re-syncs but counts every steady one", () => {
    const { clock, diagnostics } = clocked();
    diagnostics.enable();
    for (let index = 0; index < 600; index++) {
      clock.ms = index;
      diagnostics.recordResync(index % 2 === 0);
    }
    const snapshot = diagnostics.snapshot();
    assert.equal(snapshot.resyncs, 512);
    assert.equal(snapshot.steadyResyncs, 300);
    // Only the 256 steady re-syncs still kept count toward the rate.
    assert.equal(snapshot.steadyResyncsPerSecond, 256 / 0.599);
  });

  it("lists drift in milliseconds, paused voices, and missing latencies", () => {
    const { diagnostics } = clocked();
    diagnostics.enable();
    diagnostics.recordDrift(0.0123);
    diagnostics.recordDrift(-0.004);
    diagnostics.addContext("offline", {
      state: "suspended",
      sampleRate: 44_100,
    } as unknown as BaseAudioContext);
    diagnostics.addVoices(() => [
      { clipId: "v", kind: "video", playbackRate: 0.5, paused: true },
    ]);
    const report = diagnostics.report("Agent");
    assert.match(report, /Drift \(ms, latest last\): 12 -4$/m);
    assert.match(
      report,
      /offline: suspended, 44100 Hz, base n\/a, output n\/a/,
    );
    assert.match(report, /v: video, rate 0\.500, paused$/m);
  });

  it("reports no drift as none and an unknown user agent", () => {
    const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: undefined,
    });
    try {
      const report = clocked().diagnostics.report();
      assert.match(report, /User agent: unknown/);
      assert.match(report, /Drift \(ms, latest last\): none/);
    } finally {
      if (navigator) {
        Object.defineProperty(globalThis, "navigator", navigator);
      }
    }
  });
});

describe("audioDiagnostics", () => {
  it("stays off and unexposed without a page location", async () => {
    const { audioDiagnostics } = await import("./audio-diagnostics.ts");
    assert.equal(audioDiagnostics.enabled, false);
    assert.equal(
      (globalThis as { zvidAudioDiagnostics?: unknown }).zvidAudioDiagnostics,
      undefined,
    );
  });
});
