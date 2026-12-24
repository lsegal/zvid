import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RecordInputs } from "./record-inputs.ts";
import {
  availableInputs,
  getBrowserRecordingDeps,
  getRecordMediaConstraints,
  type MediaRecorderLike,
  pickRecorderMimeType,
  type RecordingDeps,
  RecordingSession,
  recordingExtension,
} from "./recording-session.ts";

class FakeTrack extends EventTarget {
  readonly kind: "audio" | "video";
  stopped = false;
  constructor(kind: "audio" | "video") {
    super();
    this.kind = kind;
  }
  stop() {
    this.stopped = true;
  }
  // The device goes away, as when a camera is unplugged.
  end() {
    this.dispatchEvent(new Event("ended"));
  }
}

function fakeStream(constraints: MediaStreamConstraints) {
  const tracks = [
    ...(constraints.video ? [new FakeTrack("video")] : []),
    ...(constraints.audio ? [new FakeTrack("audio")] : []),
  ];
  return {
    tracks,
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
    getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
  } as unknown as MediaStream & { tracks: FakeTrack[] };
}

class FakeRecorder implements MediaRecorderLike {
  state: "inactive" | "recording" | "paused" = "inactive";
  readonly mimeType: string;
  readonly stream: MediaStream;
  startedAt: number | undefined;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private readonly clock: { now: number };
  constructor(
    stream: MediaStream,
    mimeType: string | undefined,
    clock: { now: number },
  ) {
    this.stream = stream;
    this.mimeType = mimeType ?? "";
    this.clock = clock;
  }
  start() {
    this.state = "recording";
    this.startedAt = this.clock.now;
  }
  stop() {
    this.state = "inactive";
    // Like MediaRecorder: the last data, then stop, after the call returns.
    queueMicrotask(() => {
      this.ondataavailable?.({
        data: new Blob([`take from ${this.startedAt}`], {
          type: this.mimeType,
        }),
      });
      this.onstop?.();
    });
  }
}

function setup(
  inputs: Record<string, RecordInputs>,
  options: {
    deny?: string[];
    supported?: string[];
    devices?: Awaited<ReturnType<RecordingDeps["enumerateDevices"]>>;
  } = {},
) {
  const clock = { now: 1000 };
  const recorders: FakeRecorder[] = [];
  const streams = new Map<string, MediaStream & { tracks: FakeTrack[] }>();
  const requests: MediaStreamConstraints[] = [];
  const deps: RecordingDeps = {
    enumerateDevices: async () =>
      options.devices ?? [
        { kind: "videoinput", deviceId: "cam" },
        { kind: "audioinput", deviceId: "mic" },
      ],
    getUserMedia: async (constraints) => {
      requests.push(constraints);
      const video = constraints.video as { deviceId?: { exact: string } };
      const audio = constraints.audio as { deviceId?: { exact: string } };
      const id = video?.deviceId?.exact ?? audio?.deviceId?.exact ?? "";
      if (options.deny?.includes(id)) {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      }
      const stream = fakeStream(constraints);
      streams.set(id, stream);
      return stream;
    },
    isTypeSupported: (type) =>
      (options.supported ?? ["video/webm", "audio/webm"]).includes(type),
    createRecorder: (stream, { mimeType }) => {
      const recorder = new FakeRecorder(stream, mimeType, clock);
      recorders.push(recorder);
      return recorder;
    },
    resolveInputs: (trackId) =>
      inputs[trackId] ?? { video: undefined, audio: undefined },
    now: () => clock.now,
  };
  return { deps, clock, recorders, streams, requests };
}

describe("recording formats", () => {
  it("picks the first supported format for the tracks recorded", () => {
    const supported = (types: string[]) => (type: string) =>
      types.includes(type);
    assert.equal(
      pickRecorderMimeType(
        true,
        true,
        supported(["video/webm;codecs=vp8,opus", "video/mp4"]),
      ),
      "video/webm;codecs=vp8,opus",
    );
    assert.equal(
      pickRecorderMimeType(false, true, supported(["audio/mp4"])),
      "audio/mp4",
    );
    assert.equal(pickRecorderMimeType(true, false, supported([])), undefined);
    assert.equal(recordingExtension("video/webm;codecs=vp9"), "webm");
    assert.equal(recordingExtension("video/mp4"), "mp4");
    assert.equal(recordingExtension("audio/mp4"), "m4a");
  });

  it("skips a format whose support check throws", () => {
    const checked: string[] = [];
    const isTypeSupported = (type: string) => {
      checked.push(type);
      if (type === "audio/webm;codecs=opus") {
        throw new Error("unsupported codec string");
      }
      return type === "audio/webm";
    };
    assert.equal(
      pickRecorderMimeType(false, true, isTypeSupported),
      "audio/webm",
    );
    assert.deepEqual(checked, ["audio/webm;codecs=opus", "audio/webm"]);
    assert.equal(
      pickRecorderMimeType(true, true, () => {
        throw new TypeError("not supported");
      }),
      undefined,
    );
  });
});

describe("recording inputs", () => {
  it("lists attached cameras and microphones by ID", () => {
    assert.deepEqual(
      availableInputs([
        { kind: "videoinput", deviceId: "cam" },
        { kind: "audioinput", deviceId: "mic" },
        { kind: "audiooutput", deviceId: "speaker" },
      ]),
      { video: ["cam"], audio: ["mic"] },
    );
  });

  it("builds getUserMedia constraints, or none when both are None", () => {
    assert.deepEqual(
      getRecordMediaConstraints({ video: "cam", audio: undefined }),
      { video: { deviceId: { exact: "cam" } }, audio: true },
    );
    assert.deepEqual(getRecordMediaConstraints({ video: null, audio: "mic" }), {
      video: false,
      audio: { deviceId: { exact: "mic" } },
    });
    assert.equal(getRecordMediaConstraints({ video: null, audio: null }), null);
  });
});

describe("RecordingSession", () => {
  it("opens the browser's default inputs on the devices they name", async () => {
    const { deps, requests } = setup(
      {
        a: { video: undefined, audio: undefined },
        b: { video: null, audio: "line-12" },
      },
      {
        devices: [
          {
            kind: "audioinput",
            deviceId: "default",
            groupId: "usb",
            label: "Default - Line 3/4 (USB Interface)",
          },
          {
            kind: "audioinput",
            deviceId: "line-12",
            groupId: "usb",
            label: "Line 1/2 (USB Interface)",
          },
          {
            kind: "audioinput",
            deviceId: "line-34",
            groupId: "usb",
            label: "Line 3/4 (USB Interface)",
          },
          { kind: "videoinput", deviceId: "cam", groupId: "cam", label: "Cam" },
        ],
      },
    );
    await RecordingSession.open(["a", "b"], deps);
    assert.deepEqual(requests, [
      {
        video: { deviceId: { exact: "cam" } },
        audio: { deviceId: { exact: "line-34" } },
      },
      { video: false, audio: { deviceId: { exact: "line-12" } } },
    ]);
  });

  it("leaves the default to the browser when devices can't be listed", async () => {
    const { deps, requests } = setup({
      a: { video: undefined, audio: undefined },
    });
    deps.enumerateDevices = async () => {
      throw new Error("unavailable");
    };
    await RecordingSession.open(["a"], deps);
    assert.deepEqual(requests, [{ video: true, audio: true }]);
  });

  it("records every armed track from its inputs, all started together", async () => {
    const { deps, clock, recorders } = setup({
      a: { video: "cam", audio: "mic" },
      b: { video: null, audio: "mic" },
    });
    const { session, failures, skipped } = await RecordingSession.open(
      ["a", "b"],
      deps,
    );
    assert.deepEqual(failures, []);
    assert.deepEqual(skipped, []);
    assert.deepEqual(
      session.getTakes().map((take) => [take.trackId, take.hasVideo]),
      [
        ["a", true],
        ["b", false],
      ],
    );
    assert.deepEqual(
      recorders.map((recorder) => recorder.mimeType),
      ["video/webm", "audio/webm"],
    );
    assert.ok(recorders.every((recorder) => recorder.state === "inactive"));

    session.start();
    assert.deepEqual(
      recorders.map((recorder) => recorder.startedAt),
      [1000, 1000],
    );
    clock.now = 3500;
    const finished = await session.stop();
    assert.deepEqual(
      finished.map((take) => [take.trackId, take.durationSeconds]),
      [
        ["a", 2.5],
        ["b", 2.5],
      ],
    );
    assert.equal(await finished[0]?.blob.text(), "take from 1000");
    assert.equal(finished[0]?.blob.type, "video/webm");
  });

  it("releases the devices when it stops", async () => {
    const { deps, streams } = setup({ a: { video: "cam", audio: null } });
    const { session } = await RecordingSession.open(["a"], deps);
    session.start();
    await session.stop();
    assert.ok(streams.get("cam")?.tracks.every((track) => track.stopped));
  });

  it("hands shared devices back through releaseStream", async () => {
    const { deps, streams } = setup({ a: { video: "cam", audio: null } });
    const released: MediaStream[] = [];
    deps.releaseStream = (stream) => released.push(stream);
    const { session } = await RecordingSession.open(["a"], deps);
    session.start();
    await session.stop();
    assert.deepEqual(released, [streams.get("cam")]);
    // The shared owner stops the tracks, not the session.
    assert.ok(streams.get("cam")?.tracks.every((track) => !track.stopped));
  });

  it("skips tracks whose inputs are both None", async () => {
    const { deps, recorders } = setup({ a: { video: null, audio: null } });
    const { session, skipped } = await RecordingSession.open(["a"], deps);
    assert.deepEqual(skipped, ["a"]);
    assert.equal(session.isEmpty, true);
    assert.equal(recorders.length, 0);
  });

  it("reports a denied device and records the other tracks", async () => {
    const { deps } = setup(
      {
        a: { video: "cam", audio: null },
        b: { video: null, audio: "mic" },
      },
      { deny: ["cam"] },
    );
    const { session, failures } = await RecordingSession.open(["a", "b"], deps);
    assert.deepEqual(failures, [
      {
        trackId: "a",
        message: "access to the camera or microphone was denied",
      },
    ]);
    assert.deepEqual(
      session.getTakes().map((take) => take.trackId),
      ["b"],
    );
  });

  it("ends a track whose device goes away, keeping what it recorded", async () => {
    const { deps, clock, recorders, streams } = setup({
      a: { video: "cam", audio: null },
      b: { video: null, audio: "mic" },
    });
    const ended: string[] = [];
    const { session } = await RecordingSession.open(["a", "b"], deps, {
      onTrackEnded: (trackId, message) => ended.push(`${trackId}: ${message}`),
    });
    session.start();
    clock.now = 2000;
    streams.get("cam")?.tracks[0]?.end();
    assert.deepEqual(ended, ["a: its camera or microphone was disconnected"]);
    assert.equal(recorders[0]?.state, "inactive");
    assert.equal(recorders[1]?.state, "recording");

    clock.now = 5000;
    const finished = await session.stop();
    assert.deepEqual(
      finished.map((take) => [take.trackId, take.durationSeconds]),
      [
        ["a", 1],
        ["b", 4],
      ],
    );
  });

  it("stops only once", async () => {
    const { deps } = setup({ a: { video: "cam", audio: null } });
    const { session } = await RecordingSession.open(["a"], deps);
    session.start();
    assert.equal((await session.stop()).length, 1);
    assert.deepEqual(await session.stop(), []);
  });
});

describe("RecordingSession failures", () => {
  it("releases a stream whose recorder can't be made and records the rest", async () => {
    const { deps, streams, recorders } = setup({
      a: { video: "cam", audio: null },
      b: { video: null, audio: "mic" },
    });
    const create = deps.createRecorder;
    deps.createRecorder = (stream, options) => {
      if (stream.getVideoTracks().length) {
        throw Object.assign(new Error("no encoder"), { name: "NotSupported" });
      }
      return create(stream, options);
    };
    const { session, failures } = await RecordingSession.open(["a", "b"], deps);
    assert.deepEqual(failures, [{ trackId: "a", message: "no encoder" }]);
    assert.deepEqual(
      session.getTakes().map((take) => take.trackId),
      ["b"],
    );
    assert.equal(recorders.length, 1);
    assert.ok(streams.get("cam")?.tracks.every((track) => track.stopped));
    assert.ok(streams.get("mic")?.tracks.every((track) => !track.stopped));
  });

  it("ends a track whose recorder won't start, recording the others", async () => {
    const { deps, clock, recorders, streams } = setup({
      a: { video: "cam", audio: null },
      b: { video: null, audio: "mic" },
    });
    const ended: string[] = [];
    const { session } = await RecordingSession.open(["a", "b"], deps, {
      onTrackEnded: (trackId, message) => ended.push(`${trackId}: ${message}`),
    });
    const first = recorders[0];
    assert.ok(first);
    first.start = () => {
      throw Object.assign(new Error("busy"), { name: "NotReadableError" });
    };
    assert.equal(session.start(), 1000);
    assert.deepEqual(ended, [
      "a: its camera or microphone is in use by another app",
    ]);
    assert.equal(recorders[1]?.state, "recording");
    assert.ok(streams.get("cam")?.tracks.every((track) => track.stopped));

    clock.now = 3000;
    const finished = await session.stop();
    assert.deepEqual(
      finished.map((take) => [take.trackId, take.durationSeconds]),
      [["b", 2]],
    );
  });

  it("ends a track when its recorder reports an error event", async () => {
    const { deps, clock, recorders } = setup({
      a: { video: "cam", audio: null },
    });
    const ended: string[] = [];
    const { session } = await RecordingSession.open(["a"], deps, {
      onTrackEnded: (trackId, message) => ended.push(`${trackId}: ${message}`),
    });
    session.start();
    clock.now = 1500;
    recorders[0]?.onerror?.({
      error: Object.assign(new Error("lost"), { name: "NotFoundError" }),
    });
    assert.deepEqual(ended, ["a: its camera or microphone isn't connected"]);
    assert.equal(recorders[0]?.state, "inactive");
    assert.deepEqual(session.getTakes()[0]?.endedAtSeconds, 0.5);
  });

  it("describes an error event without an error as the event itself", async () => {
    const { deps, recorders } = setup({ a: { video: null, audio: "mic" } });
    const ended: string[] = [];
    const { session } = await RecordingSession.open(["a"], deps, {
      onTrackEnded: (trackId, message) => ended.push(`${trackId}: ${message}`),
    });
    session.start();
    recorders[0]?.onerror?.("encoder crashed");
    // A track ends once, however many errors follow.
    recorders[0]?.onerror?.({ error: new Error("again") });
    assert.deepEqual(ended, ["a: encoder crashed"]);
  });

  it("ignores recorder errors once the session has stopped", async () => {
    const { deps, recorders } = setup({ a: { video: "cam", audio: null } });
    const ended: string[] = [];
    const { session } = await RecordingSession.open(["a"], deps, {
      onTrackEnded: (trackId) => ended.push(trackId),
    });
    session.start();
    await session.stop();
    recorders[0]?.onerror?.({ error: new Error("late") });
    assert.deepEqual(ended, []);
  });
});

// Installs `values` as globals for the duration of `run`.
async function withGlobals(
  values: Record<string, unknown>,
  run: () => Promise<void> | void,
) {
  const saved = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  }
  try {
    await run();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
}

describe("getBrowserRecordingDeps", () => {
  const resolveInputs = () => ({ video: undefined, audio: undefined });

  class StubRecorder {
    static supported = ["video/webm"];
    static isTypeSupported(type: string) {
      return StubRecorder.supported.includes(type);
    }
    readonly stream: MediaStream;
    readonly options: { mimeType?: string };
    constructor(stream: MediaStream, options: { mimeType?: string }) {
      this.stream = stream;
      this.options = options;
    }
  }

  it("is null without getUserMedia", async () => {
    await withGlobals({ navigator: {}, MediaRecorder: StubRecorder }, () => {
      assert.equal(getBrowserRecordingDeps(resolveInputs), null);
    });
    await withGlobals(
      { navigator: undefined, MediaRecorder: StubRecorder },
      () => {
        assert.equal(getBrowserRecordingDeps(resolveInputs), null);
      },
    );
  });

  it("is null without MediaRecorder", async () => {
    await withGlobals(
      {
        navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
        MediaRecorder: undefined,
      },
      () => {
        assert.equal(getBrowserRecordingDeps(resolveInputs), null);
      },
    );
  });

  it("uses the browser's devices and MediaRecorder", async () => {
    const devices = [{ kind: "audioinput", deviceId: "mic" }];
    const requests: MediaStreamConstraints[] = [];
    const mediaDevices = {
      enumerateDevices: async () => devices,
      getUserMedia: async (constraints: MediaStreamConstraints) => {
        requests.push(constraints);
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      },
    };
    await withGlobals(
      { navigator: { mediaDevices }, MediaRecorder: StubRecorder },
      async () => {
        const deps = getBrowserRecordingDeps(resolveInputs);
        assert.ok(deps);
        assert.equal(deps.resolveInputs, resolveInputs);
        assert.equal(await deps.enumerateDevices(), devices);

        // Opening goes through the shared device captures.
        const constraints = {
          video: false,
          audio: { deviceId: { exact: "mic" } },
        };
        await assert.rejects(deps.getUserMedia(constraints), {
          name: "NotAllowedError",
        });
        assert.deepEqual(requests, [{ audio: { deviceId: { exact: "mic" } } }]);

        // A stream the shared captures don't know is simply stopped.
        const track = new FakeTrack("audio");
        deps.releaseStream?.({
          getTracks: () => [track],
        } as unknown as MediaStream);
        assert.equal(track.stopped, true);

        assert.equal(deps.isTypeSupported("video/webm"), true);
        assert.equal(deps.isTypeSupported("audio/ogg"), false);

        const stream = fakeStream({ audio: true });
        const recorder = deps.createRecorder(stream, {
          mimeType: "audio/webm",
        });
        assert.ok(recorder instanceof StubRecorder);
        assert.equal((recorder as unknown as StubRecorder).stream, stream);
        assert.deepEqual((recorder as unknown as StubRecorder).options, {
          mimeType: "audio/webm",
        });

        const before = performance.now();
        const now = deps.now();
        assert.ok(now >= before && now <= performance.now());
      },
    );
  });
});
