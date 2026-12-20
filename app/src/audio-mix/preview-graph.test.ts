import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PARAMETER_RAMP_SECONDS } from "./chain.ts";
import {
  claimPlaybackAudioSession,
  createScrubFilter,
  isIOSWebKit,
  isWebKit,
  mixContextOptions,
  setSmoothly,
} from "./preview-graph.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IOS_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1";
const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
const MAC_EDGE = `${MAC_CHROME} Edg/129.0.0.0`;
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36";
const FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:131.0) Gecko/20100101 Firefox/131.0";

const platform = (userAgent: string, maxTouchPoints = 0) => ({
  userAgent,
  platform: userAgent.includes("Macintosh") ? "MacIntel" : "iPhone",
  maxTouchPoints,
});

describe("isIOSWebKit", () => {
  it("is true on iPhone, and on an iPad that reports a Mac with touch", () => {
    assert.equal(isIOSWebKit(platform(IPHONE, 5)), true);
    assert.equal(isIOSWebKit(platform(IOS_CHROME, 5)), true);
    assert.equal(isIOSWebKit(platform(MAC_SAFARI, 5)), true);
    assert.equal(isIOSWebKit(platform(MAC_SAFARI)), false);
    assert.equal(isIOSWebKit(platform(MAC_CHROME)), false);
    assert.equal(isIOSWebKit(undefined), false);
  });
});

describe("isWebKit", () => {
  it("is true in Safari and every iOS browser, not in Blink or Gecko", () => {
    assert.equal(isWebKit(platform(IPHONE, 5)), true);
    assert.equal(isWebKit(platform(IOS_CHROME, 5)), true);
    assert.equal(isWebKit(platform(MAC_SAFARI)), true);
    assert.equal(isWebKit(platform(MAC_CHROME)), false);
    assert.equal(isWebKit(platform(MAC_EDGE)), false);
    assert.equal(isWebKit(platform(ANDROID_CHROME)), false);
    assert.equal(isWebKit(platform(FIREFOX)), false);
    assert.equal(isWebKit(undefined), false);
  });
});

describe("without a navigator", () => {
  it("is neither iOS nor WebKit", (t) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      configurable: true,
    });
    t.after(() => {
      if (descriptor) {
        Object.defineProperty(globalThis, "navigator", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "navigator");
      }
    });
    assert.equal(isIOSWebKit(), false);
    assert.equal(isWebKit(), false);
  });
});

describe("mixContextOptions", () => {
  it("asks for playback-sized buffers on iOS only", () => {
    assert.deepEqual(mixContextOptions(true), { latencyHint: "playback" });
    assert.deepEqual(mixContextOptions(false), {});
  });
});

describe("claimPlaybackAudioSession", () => {
  it("sets the audio session to playback where there is one", () => {
    const withSession = { audioSession: { type: "auto" } };
    claimPlaybackAudioSession(withSession);
    assert.equal(withSession.audioSession.type, "playback");
    assert.doesNotThrow(() => claimPlaybackAudioSession({}));
    assert.doesNotThrow(() => claimPlaybackAudioSession(undefined));
  });
});

describe("createScrubFilter", () => {
  // An AudioParam that records what is scheduled on it.
  const param = (value: number) => ({
    value,
    events: [] as string[],
    cancelAndHoldAtTime(time: number) {
      this.events.push(`hold@${time}`);
    },
    setTargetAtTime(target: number, time: number) {
      this.events.push(`target ${target}@${time}`);
    },
    setValueAtTime(target: number, time: number) {
      this.events.push(`value ${target}@${time.toFixed(2)}`);
    },
  });
  const fakeNode = <T extends object>(extra: T = {} as T) => ({
    ...extra,
    connections: [] as unknown[],
    connect(target: unknown) {
      this.connections.push(target);
    },
  });
  const gains: Array<{ gain: ReturnType<typeof param> }> = [];
  const context = {
    currentTime: 2,
    destination: fakeNode(),
    createGain() {
      const gain = fakeNode({ gain: param(1) });
      gains.push(gain);
      return gain;
    },
    createBiquadFilter: () =>
      fakeNode({ frequency: { value: 0 }, Q: { value: 0 } }),
  };

  it("ramps between the dry and high-passed paths only when the scrub changes", () => {
    const setScrubbing = createScrubFilter(
      context as unknown as AudioContext,
      fakeNode() as unknown as AudioNode,
    );
    const [dry, wet] = gains;
    assert.equal(dry.gain.value, 1);
    assert.equal(wet.gain.value, 0);
    setScrubbing(false);
    assert.deepEqual(dry.gain.events, []);

    setScrubbing(true);
    setScrubbing(true);
    assert.deepEqual(dry.gain.events, ["hold@2", "target 0@2", "value 0@2.25"]);
    assert.deepEqual(wet.gain.events, ["hold@2", "target 1@2", "value 1@2.25"]);
    context.currentTime = 3;
    setScrubbing(false);
    assert.deepEqual(dry.gain.events.slice(3), [
      "hold@3",
      "target 1@3",
      "value 1@3.25",
    ]);
  });

  it("holds an unfinished fade by hand where cancelAndHoldAtTime is missing", () => {
    gains.length = 0;
    context.currentTime = 4;
    const manual = (value: number) => {
      const { cancelAndHoldAtTime: _, ...rest } = param(value);
      return {
        ...rest,
        cancelScheduledValues(time: number) {
          this.events.push(`cancel@${time}`);
        },
      };
    };
    const setScrubbing = createScrubFilter(
      {
        ...context,
        createGain() {
          const gain = fakeNode({ gain: manual(1) });
          gains.push(gain as unknown as { gain: ReturnType<typeof param> });
          return gain;
        },
      } as unknown as AudioContext,
      fakeNode() as unknown as AudioNode,
    );
    const [dry, wet] = gains;
    setScrubbing(true);
    assert.deepEqual(dry.gain.events, [
      "cancel@4",
      "value 1@4.00",
      "target 0@4",
      "value 0@4.25",
    ]);
    assert.deepEqual(wet.gain.events, [
      "cancel@4",
      "value 0@4.00",
      "target 1@4",
      "value 1@4.25",
    ]);
  });
});

describe("setSmoothly", () => {
  const context = { currentTime: 5 } as unknown as AudioContext;

  it("ramps from the current time where the param can schedule", () => {
    const events: string[] = [];
    const param = {
      value: 0,
      cancelScheduledValues(time: number) {
        events.push(`cancel@${time}`);
      },
      setTargetAtTime(target: number, time: number, constant: number) {
        events.push(`target ${target}@${time}/${constant}`);
      },
    };
    setSmoothly(param as unknown as AudioParam, 0.5, context);
    assert.deepEqual(events, [
      "cancel@5",
      `target 0.5@5/${PARAMETER_RAMP_SECONDS / 3}`,
    ]);
    assert.equal(param.value, 0);
  });

  it("sets the value outright where the param cannot schedule", () => {
    const param = { value: 0 };
    setSmoothly(param as unknown as AudioParam, 0.5, context);
    assert.equal(param.value, 0.5);
  });
});
