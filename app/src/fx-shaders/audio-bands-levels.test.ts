import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bandFlux,
  HIGH_BAND_MAX_HZ,
  HIGH_BAND_MIN_HZ,
  LOW_BAND_MAX_HZ,
  measureLevels,
} from "./audio-bands-levels.ts";
import { FFT_SIZE } from "./audio-bands-spectrum.ts";

const BIN_COUNT = FFT_SIZE / 2;
// At 384 kHz a bin is 375 Hz wide, so no bin above DC lies below 250 Hz.
const LOW_BAND_EMPTY_RATE = 384000;
// At 3 kHz the Nyquist limit is 1.5 kHz, below where the high band starts.
const HIGH_BAND_EMPTY_RATE = 3000;

function filledBins(value: number) {
  return new Uint8Array(BIN_COUNT).fill(value);
}

describe("measureLevels", () => {
  it("averages both bands at a common sample rate", () => {
    assert.deepEqual(measureLevels(filledBins(255), 48000), {
      low: 1,
      high: 1,
    });
  });

  it("reports a low band with no bins as silent", () => {
    const levels = measureLevels(filledBins(255), LOW_BAND_EMPTY_RATE);
    assert.equal(levels.low, 0);
    // The high band still has bins at this rate and reads full scale.
    assert.equal(levels.high, 1);
  });

  it("reports a high band beyond Nyquist as silent", () => {
    const levels = measureLevels(filledBins(255), HIGH_BAND_EMPTY_RATE);
    assert.equal(levels.high, 0);
    assert.equal(levels.low, 1);
  });
});

describe("bandFlux", () => {
  it("measures the mean rise of a band's bins", () => {
    const flux = bandFlux(
      filledBins(255),
      filledBins(0),
      48000,
      HIGH_BAND_MIN_HZ,
      HIGH_BAND_MAX_HZ,
    );
    assert.equal(flux, 1);
  });

  it("is zero for a band with no bins, however much the bins rose", () => {
    assert.equal(
      bandFlux(
        filledBins(255),
        filledBins(0),
        LOW_BAND_EMPTY_RATE,
        0,
        LOW_BAND_MAX_HZ,
      ),
      0,
    );
    assert.equal(
      bandFlux(
        filledBins(255),
        filledBins(0),
        HIGH_BAND_EMPTY_RATE,
        HIGH_BAND_MIN_HZ,
        HIGH_BAND_MAX_HZ,
      ),
      0,
    );
  });
});
