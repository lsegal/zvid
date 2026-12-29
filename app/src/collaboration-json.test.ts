import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as Y from "yjs";
import { applyStateToRoot, materializeState } from "./collaboration-json.ts";

function newRoot() {
  const doc = new Y.Doc();
  return { doc, root: doc.getMap<unknown>("project") };
}

function recordChanges(root: Y.Map<unknown>) {
  const changes: Array<[string, string]> = [];
  root.observe((event) => {
    for (const [key, change] of event.changes.keys) {
      changes.push([key, change.action]);
    }
  });
  return changes;
}

describe("materializeState", () => {
  it("returns a deep copy of the initial state for an empty root", () => {
    const { root } = newRoot();
    const initial = { name: "Untitled", tracks: [{ id: "t1" }] };

    const state = materializeState(root, initial);

    assert.deepEqual(state, initial);
    assert.notEqual(state.tracks, initial.tracks);
    state.tracks[0].id = "changed";
    assert.equal(initial.tracks[0].id, "t1");
  });

  it("overrides initial keys with values stored in the root", () => {
    const { root } = newRoot();
    root.set("name", "Shared");
    root.set("extra", { nested: [1, 2] });

    const state = materializeState(root, { name: "Untitled", fps: 30 });

    assert.deepEqual(state, {
      name: "Shared",
      fps: 30,
      extra: { nested: [1, 2] },
    });
  });
});

describe("applyStateToRoot", () => {
  it("writes the state as plain JSON values", () => {
    const { root } = newRoot();

    applyStateToRoot(root, {
      name: "Clip",
      fps: 24,
      muted: false,
      cover: null,
      tracks: [{ id: "a", gain: 0.5 }],
    });

    assert.deepEqual(root.toJSON(), {
      name: "Clip",
      fps: 24,
      muted: false,
      cover: null,
      tracks: [{ id: "a", gain: 0.5 }],
    });
  });

  it("drops undefined and non-JSON object fields and nulls them in arrays", () => {
    const { root } = newRoot();

    applyStateToRoot(root, {
      kept: 1,
      missing: undefined,
      callback: () => undefined,
      symbol: Symbol("s"),
      nested: { keep: "yes", drop: undefined, fn: () => 1 },
      list: [1, undefined, () => 2, Symbol("x"), "end"],
    });

    assert.deepEqual(root.toJSON(), {
      kept: 1,
      nested: { keep: "yes" },
      list: [1, null, null, null, "end"],
    });
    assert.equal(root.has("missing"), false);
    assert.equal(root.has("callback"), false);
    assert.equal(root.has("symbol"), false);
  });

  it("removes root keys that are absent from the new state", () => {
    const { root } = newRoot();
    root.set("stale", 1);
    root.set("kept", "x");

    applyStateToRoot(root, { kept: "x", added: true });

    assert.deepEqual(Array.from(root.keys()).sort(), ["added", "kept"]);
    assert.equal(root.get("added"), true);
  });

  it("removes root keys whose new value is undefined", () => {
    const { root } = newRoot();
    root.set("gone", 1);

    applyStateToRoot(root, { gone: undefined });

    assert.equal(root.has("gone"), false);
    assert.equal(root.size, 0);
  });

  it("only writes keys whose JSON value changed", () => {
    const { root } = newRoot();
    applyStateToRoot(root, {
      same: { a: [1, 2] },
      changed: { a: 1 },
      gone: "bye",
    });
    const changes = recordChanges(root);

    applyStateToRoot(root, {
      same: { a: [1, 2] },
      changed: { a: 2 },
      fresh: "hi",
    });

    assert.deepEqual(
      changes.sort(([a], [b]) => a.localeCompare(b)),
      [
        ["changed", "update"],
        ["fresh", "add"],
        ["gone", "delete"],
      ],
    );
    assert.deepEqual(root.toJSON(), {
      same: { a: [1, 2] },
      changed: { a: 2 },
      fresh: "hi",
    });
  });

  it("makes no changes when the state already matches", () => {
    const { root } = newRoot();
    const state = { name: "Same", list: [1, { x: 2 }] };
    applyStateToRoot(root, state);
    const changes = recordChanges(root);

    applyStateToRoot(root, state);

    assert.deepEqual(changes, []);
  });

  it("does not keep references to the caller's objects", () => {
    const { root } = newRoot();
    const state = { tracks: [{ id: "a" }] };

    applyStateToRoot(root, state);
    state.tracks[0].id = "mutated";

    assert.deepEqual(root.get("tracks"), [{ id: "a" }]);
  });

  it("round-trips through materializeState", () => {
    const { root } = newRoot();
    const state = { name: "Trip", fps: 60, tracks: [{ id: "a" }] };

    applyStateToRoot(root, state);

    assert.deepEqual(materializeState(root, { name: "", fps: 30 }), state);
  });

  it("rejects state that does not normalize to a JSON object", () => {
    const { root } = newRoot();
    root.set("kept", 1);
    const message = /Collaborative project state must be a JSON object\./;

    for (const bad of [[1, 2], "text", 5, null, undefined, () => ({})]) {
      assert.throws(
        () => applyStateToRoot(root, bad as unknown as Record<string, unknown>),
        message,
      );
    }
    assert.deepEqual(root.toJSON(), { kept: 1 });
  });
});
