import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { meterFftSize, OfflineAudioBands } from "./audio-bands.ts";

describe("meterFftSize", () => {
  it("holds about 80 ms of samples, the smallest power of two that does", () => {
    assert.equal(meterFftSize(44_100), 4096);
    assert.equal(meterFftSize(48_000), 4096);
    assert.equal(meterFftSize(96_000), 8192);
  });

  it("stays within the sizes an analyser accepts", () => {
    assert.equal(meterFftSize(100), 32);
    assert.equal(meterFftSize(768_000), 32768);
  });
});

const SAMPLE_RATE = 48_000;

// Half a second of a 60 Hz sine with a hit every 125 ms, loud enough to
// register in the low band.
function kickTrack(scale: number) {
  const samples = new Float32Array(SAMPLE_RATE / 2);
  for (let index = 0; index < samples.length; index++) {
    const seconds = index / SAMPLE_RATE;
    const envelope = Math.exp(-((seconds % 0.125) * 40));
    samples[index] = scale * envelope * Math.sin(2 * Math.PI * 60 * seconds);
  }
  return samples;
}

describe("OfflineAudioBands.fromChannels", () => {
  it("measures identical channels the same as their mono signal", () => {
    const mono = kickTrack(0.8);
    const fromMono = new OfflineAudioBands(mono, SAMPLE_RATE).at(0.4);
    const fromStereo = OfflineAudioBands.fromChannels(
      [mono, Float32Array.from(mono)],
      SAMPLE_RATE,
    ).at(0.4);
    assert.ok(fromMono.low > 0);
    assert.deepEqual(fromStereo, fromMono);
  });

  it("averages channels, so one silent channel halves the signal", () => {
    const loud = kickTrack(0.8);
    const silent = new Float32Array(loud.length);
    const halved = new OfflineAudioBands(kickTrack(0.4), SAMPLE_RATE).at(0.4);
    const mixed = OfflineAudioBands.fromChannels(
      [loud, silent],
      SAMPLE_RATE,
    ).at(0.4);
    assert.ok(Math.abs(mixed.low - halved.low) < 1e-6);
    assert.ok(Math.abs(mixed.high - halved.high) < 1e-6);
  });

  it("cancels channels in opposite phase to silence", () => {
    const left = kickTrack(0.8);
    const right = left.map((sample) => -sample);
    const silence = new OfflineAudioBands(
      new Float32Array(left.length),
      SAMPLE_RATE,
    ).at(0.4);
    const bands = OfflineAudioBands.fromChannels(
      [left, right],
      SAMPLE_RATE,
    ).at(0.4);
    assert.deepEqual(bands, silence);
  });

  it("treats no channels as silence", () => {
    const silence = new OfflineAudioBands(new Float32Array(0), SAMPLE_RATE).at(
      0.4,
    );
    assert.deepEqual(
      OfflineAudioBands.fromChannels([], SAMPLE_RATE).at(0.4),
      silence,
    );
  });
});
