import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WebrtcProvider } from "y-webrtc";
import { mapCollaborators, someRemoteState } from "./collaboration-presence.ts";
import type { BaseControllerContext } from "./collaboration-types.ts";

const LOCAL_ID = 1;

function fakeProvider(states: Array<[number, unknown]>) {
  return {
    awareness: { getStates: () => new Map(states) },
    doc: { clientID: LOCAL_ID },
  } as unknown as WebrtcProvider;
}

function fakeContext(states: Array<[number, unknown]>) {
  const provider = fakeProvider(states);
  return { provider, doc: provider.doc } as unknown as BaseControllerContext;
}

describe("mapCollaborators", () => {
  it("returns no collaborators when awareness is empty", () => {
    assert.deepEqual(mapCollaborators(fakeProvider([])), []);
  });

  it("maps user name, color, and local flag", () => {
    const [entry] = mapCollaborators(
      fakeProvider([[LOCAL_ID, { user: { name: "Ada", color: "#ff0000" } }]]),
    );
    assert.deepEqual(entry, {
      clientId: LOCAL_ID,
      name: "Ada",
      color: "#ff0000",
      cursor: undefined,
      isLocal: true,
    });
  });

  it("falls back to a guest name and default color for missing or blank text", () => {
    const result = mapCollaborators(
      fakeProvider([
        [7, {}],
        [8, { user: { name: "   ", color: "" } }],
        [9, { user: { name: 42, color: null } }],
      ]),
    );
    assert.deepEqual(
      result.map(({ name, color }) => ({ name, color })),
      [
        { name: "Guest 7", color: "#7ca1ff" },
        { name: "Guest 8", color: "#7ca1ff" },
        { name: "Guest 9", color: "#7ca1ff" },
      ],
    );
  });

  it("keeps in-range cursors and clamps out-of-range ones to 0..1", () => {
    const result = mapCollaborators(
      fakeProvider([
        [2, { user: { name: "A" }, cursor: { x: 0.25, y: 0.75 } }],
        [3, { user: { name: "B" }, cursor: { x: -2, y: 5 } }],
        [4, { user: { name: "C" }, cursor: { x: 1.5, y: -0.1 } }],
      ]),
    );
    assert.deepEqual(
      result.map((entry) => entry.cursor),
      [
        { x: 0.25, y: 0.75 },
        { x: 0, y: 1 },
        { x: 1, y: 0 },
      ],
    );
  });

  it("drops cursors that are missing, not objects, or not finite numbers", () => {
    const cursors = [
      null,
      "0.5,0.5",
      { x: 0.5 },
      { x: "0.5", y: 0.5 },
      { x: 0.5, y: Number.NaN },
      { x: Number.POSITIVE_INFINITY, y: 0.5 },
    ];
    const result = mapCollaborators(
      fakeProvider(
        cursors.map((cursor, index) => [
          index + 10,
          { user: { name: `U${index}` }, cursor },
        ]),
      ),
    );
    assert.equal(result.length, cursors.length);
    for (const entry of result) {
      assert.equal(entry.cursor, undefined, entry.name);
    }
  });

  it("sorts the local client first, then by name", () => {
    const result = mapCollaborators(
      fakeProvider([
        [5, { user: { name: "Zed" } }],
        [6, { user: { name: "Bea" } }],
        [LOCAL_ID, { user: { name: "Zoe" } }],
        [3, { user: { name: "Abe" } }],
      ]),
    );
    assert.deepEqual(
      result.map(({ name, isLocal }) => [name, isLocal]),
      [
        ["Zoe", true],
        ["Abe", false],
        ["Bea", false],
        ["Zed", false],
      ],
    );
  });
});

describe("someRemoteState", () => {
  it("returns false when only the local client has state", () => {
    const ctx = fakeContext([[LOCAL_ID, { shareEnded: true }]]);
    let calls = 0;
    const result = someRemoteState(ctx, () => {
      calls += 1;
      return true;
    });
    assert.equal(result, false);
    assert.equal(calls, 0, "the local state is never tested");
  });

  it("returns true when a remote client's state matches", () => {
    const ctx = fakeContext([
      [LOCAL_ID, { shareEnded: true }],
      [2, { shareEnded: false }],
      [3, { shareEnded: true }],
    ]);
    assert.equal(
      someRemoteState(ctx, (state) => state.shareEnded === true),
      true,
    );
  });

  it("returns false when no remote client's state matches", () => {
    const ctx = fakeContext([
      [LOCAL_ID, { shareEnded: true }],
      [2, { shareEnded: false }],
    ]);
    assert.equal(
      someRemoteState(ctx, (state) => state.shareEnded === true),
      false,
    );
  });

  it("stops testing states after the first match", () => {
    const ctx = fakeContext([
      [2, { id: "a" }],
      [3, { id: "b" }],
      [4, { id: "c" }],
    ]);
    const seen: unknown[] = [];
    someRemoteState(ctx, (state) => {
      seen.push((state as { id: string }).id);
      return (state as { id: string }).id === "b";
    });
    assert.deepEqual(seen, ["a", "b"]);
  });
});
