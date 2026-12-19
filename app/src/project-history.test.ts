import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isProjectEditAction,
  type ProjectHistoryState,
  projectHistoryReducer,
} from "./project-history.ts";

describe("isProjectEditAction", () => {
  it("counts commits, gestures, undo and redo as edits", () => {
    const updater = (current: number) => current + 1;
    assert.equal(
      isProjectEditAction({ type: "commit", label: "Edit", updater }),
      true,
    );
    assert.equal(isProjectEditAction({ type: "transient", updater }), true);
    assert.equal(isProjectEditAction({ type: "amend", updater }), true);
    assert.equal(isProjectEditAction({ type: "undo" }), true);
    assert.equal(isProjectEditAction({ type: "redo" }), true);
  });

  it("does not count a session swapped in from elsewhere", () => {
    assert.equal(isProjectEditAction({ type: "replace", snapshot: 1 }), false);
    assert.equal(
      isProjectEditAction({
        type: "restore",
        history: { past: [], present: 1, future: [] },
      }),
      false,
    );
  });
});

describe("amending", () => {
  type State = { value: number; known?: true };
  const known = (current: State): State =>
    current.known ? current : { ...current, known: true };
  const history: ProjectHistoryState<State> = {
    past: [{ snapshot: { value: 1 }, label: "One" }],
    present: { value: 2 },
    future: [{ snapshot: { value: 3 }, label: "Three" }],
  };

  it("adds no undo step, and changes every state in the history", () => {
    const next = projectHistoryReducer(history, {
      type: "amend",
      updater: known,
    });
    assert.deepEqual(next, {
      past: [{ snapshot: { value: 1, known: true }, label: "One" }],
      present: { value: 2, known: true },
      future: [{ snapshot: { value: 3, known: true }, label: "Three" }],
    });
    const undone = projectHistoryReducer<State>(next, { type: "undo" });
    assert.deepEqual(undone.present, { value: 1, known: true });
    const redone = projectHistoryReducer(undone, { type: "redo" });
    assert.deepEqual(redone.present, { value: 2, known: true });
  });

  it("carries through a gesture's undo step", () => {
    const gesture = projectHistoryReducer(history, {
      type: "transient",
      updater: (current) => ({ ...current, value: 20 }),
    });
    const amended = projectHistoryReducer(gesture, {
      type: "amend",
      updater: known,
    });
    const ended = projectHistoryReducer(amended, {
      type: "commit",
      label: "Gesture",
      updater: (current) => current,
    });
    assert.deepEqual(ended.past.at(-1)?.snapshot, { value: 2, known: true });
    assert.deepEqual(ended.present, { value: 20, known: true });
  });

  it("is no change when the present state has nothing to amend", () => {
    const current: ProjectHistoryState<State> = {
      ...history,
      present: { value: 2, known: true },
    };
    const next = projectHistoryReducer(current, {
      type: "amend",
      updater: known,
    });
    assert.equal(next, current);
  });
});

describe("undo and redo during a gesture", () => {
  type State = { bpm: number; opacity: number };
  const history: ProjectHistoryState<State> = {
    past: [{ snapshot: { bpm: 120, opacity: 1 }, label: "Adjust BPM" }],
    present: { bpm: 130, opacity: 1 },
    future: [{ snapshot: { bpm: 130, opacity: 0.5 }, label: "Later" }],
  };
  const drag = (state: ProjectHistoryState<State>, opacity: number) =>
    projectHistoryReducer(state, {
      type: "transient",
      updater: (current) => ({ ...current, opacity }),
    });

  it("waits for the gesture's commit instead of reaching an older edit", () => {
    const mid = drag(history, 0.81);
    assert.equal(projectHistoryReducer(mid, { type: "undo" }), mid);
    assert.equal(projectHistoryReducer(mid, { type: "redo" }), mid);

    const released = projectHistoryReducer(drag(mid, 0.51), {
      type: "commit",
      label: "Change Opacity",
      updater: (current) => current,
    });
    assert.deepEqual(released.present, { bpm: 130, opacity: 0.51 });
    assert.deepEqual(
      released.past.map((entry) => entry.label),
      ["Adjust BPM", "Change Opacity"],
    );

    const undone = projectHistoryReducer(released, { type: "undo" });
    assert.deepEqual(undone.present, { bpm: 130, opacity: 1 });
    const undoneTwice = projectHistoryReducer(undone, { type: "undo" });
    assert.deepEqual(undoneTwice.present, { bpm: 120, opacity: 1 });
    const redone = projectHistoryReducer(undoneTwice, { type: "redo" });
    assert.deepEqual(redone.present, { bpm: 130, opacity: 1 });
  });
});

describe("swapping in a whole session", () => {
  const history: ProjectHistoryState<number> = {
    past: [{ snapshot: 1, label: "One" }],
    present: 2,
    future: [{ snapshot: 3, label: "Three" }],
  };

  it("replaces the present and clears undo and redo", () => {
    assert.deepEqual(
      projectHistoryReducer(history, { type: "replace", snapshot: 9 }),
      { past: [], present: 9, future: [] },
    );
  });

  it("keeps the history when the replacement is the present state", () => {
    assert.equal(
      projectHistoryReducer(history, { type: "replace", snapshot: 2 }),
      history,
    );
  });

  it("drops an in-progress gesture when replacing", () => {
    const gesture = projectHistoryReducer(history, {
      type: "transient",
      updater: () => 20,
    });
    const replaced = projectHistoryReducer(gesture, {
      type: "replace",
      snapshot: 9,
    });
    assert.equal(replaced.transientBase, undefined);
    assert.deepEqual(replaced.past, []);
  });

  it("restores a whole history, dropping any gesture in progress", () => {
    const gesture = projectHistoryReducer(history, {
      type: "transient",
      updater: () => 20,
    });
    const saved: ProjectHistoryState<number> = {
      past: [{ snapshot: 5, label: "Five" }],
      present: 6,
      future: [{ snapshot: 7, label: "Seven" }],
      transientBase: 4,
    };
    const restored = projectHistoryReducer(gesture, {
      type: "restore",
      history: saved,
    });
    assert.deepEqual(restored, {
      past: saved.past,
      present: 6,
      future: saved.future,
    });
    assert.equal("transientBase" in restored, false);
  });

  it("ignores an unknown action", () => {
    const unknown = { type: "bogus" } as unknown as Parameters<
      typeof projectHistoryReducer<number>
    >[1];
    assert.equal(projectHistoryReducer(history, unknown), history);
  });
});
