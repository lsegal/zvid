import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  deleteShortcut,
  duplicateClipShortcut,
  splitClipShortcut,
} from "./clips.ts";
import type { ShortcutContext } from "./types.ts";

let calls: string[];

function record(name: string) {
  return (value: unknown) => {
    calls.push(`${name}(${JSON.stringify(value)})`);
  };
}

function context(overrides: Partial<ShortcutContext> = {}) {
  return {
    clipActionsRef: {
      current: {
        split: record("split"),
        duplicate: record("duplicate"),
        remove: record("remove"),
        deleteSelection: record("deleteSelection"),
      },
    },
    sourceClipActionsRef: {
      current: {
        duplicate: record("source.duplicate"),
        remove: record("source.remove"),
      },
    },
    deleteSourceTrack: record("deleteSourceTrack"),
    duplicateSourceTrack: record("duplicateSourceTrack"),
    pendingSelection: undefined,
    selectedClip: undefined,
    selectedSourceSpan: undefined,
    selectedSourceTrack: undefined,
    ...overrides,
  } as unknown as ShortcutContext;
}

function keyEvent() {
  const event = {
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event as typeof event & KeyboardEvent;
}

const clip = { id: "clip-1" } as unknown as ShortcutContext["selectedClip"];

describe("clip shortcuts", () => {
  beforeEach(() => {
    calls = [];
  });

  it("splits the selected layer clip", () => {
    const event = keyEvent();
    splitClipShortcut.run(context({ selectedClip: clip }), event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(calls, [`split(${JSON.stringify(clip)})`]);
  });

  it("leaves Mod+E alone without a selected clip", () => {
    const event = keyEvent();
    splitClipShortcut.run(context(), event);
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(calls, []);
  });

  it("leaves Mod+D alone when nothing is selected", () => {
    const event = keyEvent();
    duplicateClipShortcut.run(context(), event);
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(calls, []);
  });

  it("leaves Delete alone when nothing is selected", () => {
    const event = keyEvent();
    deleteShortcut.run(context(), event);
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(calls, []);
  });
});
