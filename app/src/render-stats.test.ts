import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  RENDER_STATS_STORAGE_KEY,
  recordRenderFrame,
  renderStats,
} from "./render-stats.ts";

// The module reads the debug flag once and keeps its logging window between
// calls, so these tests share one module with logging on and a clock that
// only moves forward. See render-stats-storage.test.ts for logging off.
const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);
const originalInfo = console.info;
let lines: string[] = [];

before(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string) => (key === RENDER_STATS_STORAGE_KEY ? "1" : null),
    },
  });
  console.info = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
});

beforeEach(() => {
  lines = [];
});

after(() => {
  console.info = originalInfo;
  if (originalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("render stats", () => {
  it("starts every counter at zero", () => {
    assert.equal(RENDER_STATS_STORAGE_KEY, "zvid.debug.renderStats");
    assert.deepEqual(renderStats, {
      targetAllocations: 0,
      textRasterizations: 0,
      fillRasterizations: 0,
    });
  });

  it("logs a second's frame times and per-second counts", () => {
    recordRenderFrame(4, 100);
    renderStats.targetAllocations += 3;
    renderStats.textRasterizations += 6;
    renderStats.fillRasterizations += 1;
    recordRenderFrame(8, 600);
    assert.deepEqual(lines, [], "nothing is logged before a second passes");

    recordRenderFrame(6, 1100);
    assert.deepEqual(lines, [
      "[render] 3 fps, frame 6.00 ms avg / 8.00 ms max, " +
        "targets 3/s, text 6/s, fill 1/s",
    ]);
  });

  it("starts a new window after logging", () => {
    // Only work and frames since the last log at 1100 are reported.
    renderStats.textRasterizations += 4;
    recordRenderFrame(2, 2000);
    recordRenderFrame(3, 3100);
    assert.deepEqual(lines, [
      "[render] 1 fps, frame 2.50 ms avg / 3.00 ms max, " +
        "targets 0/s, text 2/s, fill 0/s",
    ]);
  });

  it("uses performance.now when no time is given", () => {
    // Log once far ahead of the real clock so the next window starts there.
    const start = performance.now();
    recordRenderFrame(1, start + 10_000);
    lines = [];

    recordRenderFrame(5);
    assert.deepEqual(lines, [], "the default time is before the window ends");
    recordRenderFrame(7, start + 12_000);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\[render\] 1 fps, frame 6\.00 ms avg \/ 7\.00/);
  });
});
