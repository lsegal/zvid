import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { recordRenderFrame, renderStats } from "./render-stats.ts";

// Logging is decided once per module load, so the logging-on cases live in
// render-stats.test.ts and this file covers storage that cannot be read.
const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);
const originalInfo = console.info;
const lines: string[] = [];
let reads = 0;

before(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: () => {
        reads++;
        throw new Error("SecurityError: storage is disabled");
      },
    },
  });
  console.info = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
});

after(() => {
  console.info = originalInfo;
  if (originalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("render stats without readable storage", () => {
  it("keeps logging off when reading the flag throws", () => {
    renderStats.targetAllocations += 2;
    assert.doesNotThrow(() => recordRenderFrame(5, 1));
    recordRenderFrame(5, 5000);
    recordRenderFrame(5, 9000);

    assert.deepEqual(lines, []);
    assert.equal(reads, 1, "the failed read is cached");
    assert.equal(renderStats.targetAllocations, 2);
  });
});
