import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMidiActivity,
  describeMidiData,
  formatActivityAge,
  MIDI_ACTIVITY_DECAY_MS,
} from "./activity.ts";
import type { MidiInputInfo } from "./input-hub.ts";

const KEYS: MidiInputInfo = { id: "keys", name: "Test Keys" };
const PADS: MidiInputInfo = { id: "pads", name: "Test Pads" };

// A store on a clock and frames the test moves by hand.
function fakeActivity() {
  let time = 1000;
  let frames: (() => void)[] = [];
  const activity = createMidiActivity({
    now: () => time,
    requestFrame: (callback) => frames.push(callback),
  });
  let updates = 0;
  activity.subscribe(() => {
    updates += 1;
  });
  return {
    activity,
    advance(ms: number) {
      time += ms;
    },
    frame() {
      const due = frames;
      frames = [];
      for (const callback of due) {
        callback();
      }
    },
    pendingFrames: () => frames.length,
    updates: () => updates,
  };
}

test("a message lights its device and the global light until it decays", () => {
  const store = fakeActivity();
  store.activity.record(KEYS, [0x90, 60, 100], true);
  assert.equal(store.activity.isLit(), true);
  assert.equal(store.activity.isLit("keys"), true);
  store.advance(MIDI_ACTIVITY_DECAY_MS - 1);
  assert.equal(store.activity.isLit("keys"), true);
  store.advance(1);
  assert.equal(store.activity.isLit("keys"), false);
  assert.equal(store.activity.isLit(), false);
});

test("lights only the device that sent", () => {
  const store = fakeActivity();
  store.activity.record(PADS, [0x99, 36, 90], true);
  assert.equal(store.activity.isLit("pads"), true);
  assert.equal(store.activity.isLit("keys"), false);
  assert.equal(store.activity.last("keys"), undefined);
});

test("an input MIDI doesn't play from lights its own light, not the global one", () => {
  const store = fakeActivity();
  store.activity.record(PADS, [0x99, 36, 90], false);
  assert.equal(store.activity.isLit("pads"), true);
  assert.equal(store.activity.isLit(), false);
  assert.equal(store.activity.last(), undefined);
});

test("a stream of messages updates subscribers once a frame", () => {
  const store = fakeActivity();
  for (let value = 0; value < 500; value++) {
    store.activity.record(KEYS, [0xb0, 1, value & 0x7f], true);
  }
  assert.equal(store.updates(), 0);
  assert.equal(store.pendingFrames(), 1);
  store.frame();
  assert.equal(store.updates(), 1);
});

test("keeps updating each frame while lit, and stops once it goes out", () => {
  const store = fakeActivity();
  store.activity.record(KEYS, [0xf8], true);
  store.frame();
  assert.equal(store.pendingFrames(), 1);
  store.advance(MIDI_ACTIVITY_DECAY_MS);
  store.frame();
  assert.equal(store.updates(), 2);
  assert.equal(store.pendingFrames(), 0);
});

test("ignores active sensing, a keyboard's keepalive", () => {
  const store = fakeActivity();
  store.activity.record(KEYS, [0xfe], true);
  assert.equal(store.activity.isLit(), false);
  assert.equal(store.pendingFrames(), 0);
});

test("remembers the last message's device and summary", () => {
  const store = fakeActivity();
  store.activity.record(KEYS, [0x90, 60, 100], true);
  store.activity.record(PADS, [0xb2, 7, 64], true);
  assert.deepEqual(store.activity.last(), {
    at: 1000,
    device: "Test Pads",
    summary: "CC 7, channel 3, value 64",
  });
  assert.equal(
    store.activity.last("keys")?.summary,
    "Note On, channel 1, note 60, velocity 100",
  );
});

test("describes each kind of message", () => {
  assert.equal(describeMidiData([0x80, 60, 0]), "Note Off, channel 1, note 60");
  assert.equal(describeMidiData([0x90, 60, 0]), "Note Off, channel 1, note 60");
  assert.equal(
    describeMidiData([0xa1, 60, 30]),
    "Poly Pressure, channel 2, note 60, value 30",
  );
  assert.equal(
    describeMidiData([0xcf, 5]),
    "Program Change, channel 16, program 5",
  );
  assert.equal(
    describeMidiData([0xd0, 90]),
    "Channel Pressure, channel 1, value 90",
  );
  assert.equal(
    describeMidiData([0xe0, 0, 0x40]),
    "Pitch Bend, channel 1, value 0",
  );
  assert.equal(
    describeMidiData([0xe0, 0x7f, 0x7f]),
    "Pitch Bend, channel 1, value 8191",
  );
  assert.equal(describeMidiData([0xf8]), "Clock");
  assert.equal(describeMidiData([0xf0, 0x7e, 0xf7]), "SysEx");
  assert.equal(describeMidiData([0xf4]), "System message");
});

test("calls a stray data byte or an empty message unknown", () => {
  assert.equal(describeMidiData([0x40, 1, 2]), "Unknown message");
  assert.equal(describeMidiData([]), "Unknown message");
});

test("an unsubscribed listener hears no more updates", () => {
  const store = fakeActivity();
  let heard = 0;
  const unsubscribe = store.activity.subscribe(() => {
    heard += 1;
  });
  store.activity.record(KEYS, [0x90, 60, 100], true);
  store.frame();
  assert.equal(heard, 1);
  unsubscribe();
  store.frame();
  assert.equal(heard, 1);
  assert.equal(store.updates(), 2);
});

test("updates on an animation frame when the platform has one", () => {
  const frames: FrameRequestCallback[] = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  try {
    const activity = createMidiActivity({ now: () => 0 });
    let heard = 0;
    activity.subscribe(() => {
      heard += 1;
    });
    activity.record(KEYS, [0x90, 60, 100], true);
    assert.equal(frames.length, 1);
    assert.equal(heard, 0);
    frames[0]?.(0);
    assert.equal(heard, 1);
  } finally {
    globalThis.requestAnimationFrame = original;
  }
});

test("falls back to a 16 ms timer without animation frames", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const original = globalThis.requestAnimationFrame;
  // @ts-expect-error: simulate a platform without animation frames.
  globalThis.requestAnimationFrame = undefined;
  try {
    let time = 0;
    const activity = createMidiActivity({ now: () => time });
    let heard = 0;
    activity.subscribe(() => {
      heard += 1;
    });
    activity.record(KEYS, [0x90, 60, 100], true);
    t.mock.timers.tick(15);
    assert.equal(heard, 0);
    t.mock.timers.tick(1);
    assert.equal(heard, 1);
    time = MIDI_ACTIVITY_DECAY_MS;
    t.mock.timers.tick(16);
    assert.equal(heard, 2);
  } finally {
    globalThis.requestAnimationFrame = original;
  }
});

test("formats the time since the last message", () => {
  assert.equal(formatActivityAge(400), "just now");
  assert.equal(formatActivityAge(2300), "2.3 s ago");
  assert.equal(formatActivityAge(185_000), "3 min ago");
});
