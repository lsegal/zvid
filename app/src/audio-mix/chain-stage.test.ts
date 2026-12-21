import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBuffers } from "./chain-ramp.ts";
import { ChainStage, type StageHost } from "./chain-stage.ts";
import { testStage } from "./chain-test-utils.ts";
import {
  type AudioBlockTime,
  type AudioEffectDsp,
  DEFAULT_TIME_SIGNATURE,
} from "./processor.ts";

const HOST: StageHost = { sampleRate: 8000, channels: 1, maxFrames: 16 };
const FRAMES = 16;
const TIME: AudioBlockTime = {
  bpm: 120,
  signature: DEFAULT_TIME_SIGNATURE,
  sampleRate: HOST.sampleRate,
  timeSeconds: 0,
};

// A processor per creation, each writing its own number (1, 2, ...) to the
// output and logging which one ran at which Mode switch and Level value.
function trackingDsp() {
  const runs: { id: number; mode: string; level: number }[] = [];
  const resets: number[] = [];
  let created = 0;
  const dsp: AudioEffectDsp = {
    effectName: "Tracking",
    createProcessor() {
      created++;
      const id = created;
      resets[id] = 0;
      return {
        process(_input, output, frames, params) {
          runs.push({
            id,
            mode: params.switch("Mode"),
            level: params.value("Level"),
          });
          for (const channel of output) {
            channel.fill(id, 0, frames);
          }
        },
        reset() {
          resets[id]++;
        },
      };
    },
  };
  return {
    dsp,
    runs,
    resets,
    created: () => created,
  };
}

function block(value: number) {
  const [buffer] = createBuffers(1, FRAMES);
  buffer.fill(value);
  return [buffer];
}

// Processes one block and returns the processors that ran in it.
function step(
  stage: ChainStage,
  tracking: ReturnType<typeof trackingDsp>,
  value = 0.5,
) {
  const from = tracking.runs.length;
  const output = stage.process(block(value), FRAMES, TIME);
  return { output: output[0], ran: tracking.runs.slice(from) };
}

describe("ChainStage", () => {
  it("passes the input through untouched when the effect has no processor", () => {
    const stage = new ChainStage(testStage("Missing"), undefined, HOST);
    const input = block(0.25);
    assert.equal(stage.process(input, FRAMES, TIME), input);
  });

  it("starts ramping a number the stage didn't have from its first value", () => {
    const tracking = trackingDsp();
    const stage = new ChainStage(
      testStage("Tracking", {}, { switches: { Mode: "a" } }),
      tracking.dsp,
      HOST,
    );
    assert.equal(stage.value("Level"), 0);
    stage.update(
      testStage("Tracking", { Level: 0.7 }, { switches: { Mode: "a" } }),
    );
    assert.equal(stage.value("Level"), 0.7);
    const { ran } = step(stage, tracking);
    assert.deepEqual(ran, [{ id: 1, mode: "a", level: 0.7 }]);
    assert.ok(
      stage.number("Level").every((value) => Math.abs(value - 0.7) < 1e-6),
    );
    assert.equal(stage.changing("Level"), false);
  });

  it("keeps the older processor to reuse when the switch changes again mid-crossfade", () => {
    const tracking = trackingDsp();
    const at = (mode: string) =>
      testStage("Tracking", {}, { switches: { Mode: mode } });
    const stage = new ChainStage(at("a"), tracking.dsp, HOST);
    assert.deepEqual(step(stage, tracking).ran, [
      { id: 1, mode: "a", level: 0 },
    ]);

    // The crossfade from "a" lasts longer than a block, so it is still
    // going when the switch changes again.
    stage.update(at("b"));
    assert.deepEqual(
      step(stage, tracking).ran.map(({ id, mode }) => [id, mode]),
      [
        [2, "b"],
        [1, "a"],
      ],
    );

    stage.update(at("c"));
    const { ran } = step(stage, tracking);
    // The processor that was fading out is reset and runs at "c" while the
    // one at "b" fades out: nothing new is made.
    assert.deepEqual(
      ran.map(({ id, mode }) => [id, mode]),
      [
        [1, "c"],
        [2, "b"],
      ],
    );
    assert.equal(tracking.created(), 2);
    assert.equal(tracking.resets[1], 1);
    assert.equal(tracking.resets[2], 0);
  });

  it("drops a crossfade when the input falls silent, then resumes on one processor", () => {
    const tracking = trackingDsp();
    const at = (mode: string) =>
      testStage("Tracking", {}, { switches: { Mode: mode } });
    const stage = new ChainStage(at("a"), tracking.dsp, HOST);
    step(stage, tracking);
    stage.update(at("b"));
    const fading = step(stage, tracking);
    assert.equal(fading.ran.length, 2);
    // Blended between the new processor (2) and the fading one (1).
    assert.ok(fading.output[0] > 1 && fading.output[0] < 2);

    const silent = step(stage, tracking, 0);
    assert.deepEqual(silent.ran, []);
    assert.ok(silent.output.every((value) => value === 0));

    // Only the reused processor runs, at "b": the crossfade is gone.
    const resumed = step(stage, tracking);
    assert.deepEqual(
      resumed.ran.map(({ id, mode }) => [id, mode]),
      [[2, "b"]],
    );
    assert.ok(resumed.output.every((value) => value === 2));
    assert.equal(tracking.created(), 2);
    assert.equal(tracking.resets[2], 1);
    assert.equal(tracking.resets[1], 0);
  });
});
