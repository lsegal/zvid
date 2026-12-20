import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  disarmAllTracks,
  getArmedTrackIds,
  isTrackArmed,
  pruneArmedTracks,
  setTrackArmed,
  subscribeArmedTracks,
  toggleTrackArmed,
  useArmedTrackIds,
  useTrackArmed,
} from "./record-arm.ts";

// React DOM renders a component that returns null without touching the DOM,
// so a stub container and the few globals its update path reads are enough.
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};

function stubContainer() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  return {
    ...listeners,
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    textContent: "",
    ownerDocument: { ...listeners, activeElement: null },
  } as unknown as HTMLElement;
}

afterEach(disarmAllTracks);

describe("record arm", () => {
  it("toggles a track's armed state", () => {
    assert.equal(isTrackArmed("a"), false);
    toggleTrackArmed("a");
    assert.equal(isTrackArmed("a"), true);
    toggleTrackArmed("a");
    assert.equal(isTrackArmed("a"), false);
  });

  it("arms several tracks at once", () => {
    toggleTrackArmed("a");
    toggleTrackArmed("b");
    setTrackArmed("c", true);
    assert.deepEqual([...getArmedTrackIds()], ["a", "b", "c"]);
    setTrackArmed("b", false);
    assert.deepEqual([...getArmedTrackIds()], ["a", "c"]);
  });

  it("disarms tracks that were removed", () => {
    toggleTrackArmed("a");
    toggleTrackArmed("b");
    pruneArmedTracks(["b", "c"]);
    assert.deepEqual([...getArmedTrackIds()], ["b"]);
  });

  it("notifies listeners only when the armed set changes", () => {
    let calls = 0;
    const unsubscribe = subscribeArmedTracks(() => calls++);
    const before = getArmedTrackIds();
    setTrackArmed("a", true);
    assert.equal(calls, 1);
    assert.notEqual(getArmedTrackIds(), before);
    setTrackArmed("a", true);
    pruneArmedTracks(["a"]);
    assert.equal(calls, 1);
    pruneArmedTracks([]);
    assert.equal(calls, 2);
    unsubscribe();
    setTrackArmed("a", true);
    assert.equal(calls, 2);
  });
});

describe("record arm hooks", () => {
  let root: Root | undefined;
  const renders: { ids: ReadonlySet<string>; armed: boolean }[] = [];

  function Probe({ trackId }: { trackId: string }) {
    renders.push({ ids: useArmedTrackIds(), armed: useTrackArmed(trackId) });
    return null;
  }

  async function mount(trackId: string) {
    root = createRoot(stubContainer());
    await act(async () => root?.render(createElement(Probe, { trackId })));
  }

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    renders.length = 0;
  });

  const last = () => renders.at(-1);

  it("reads the armed set and track state on mount", async () => {
    setTrackArmed("a", true);
    await mount("a");
    assert.equal(last()?.ids, getArmedTrackIds());
    assert.deepEqual([...(last()?.ids ?? [])], ["a"]);
    assert.equal(last()?.armed, true);
  });

  it("re-renders with the new state when tracks are armed and disarmed", async () => {
    await mount("a");
    assert.equal(last()?.armed, false);
    assert.equal(last()?.ids.size, 0);

    await act(async () => toggleTrackArmed("a"));
    assert.equal(last()?.armed, true);
    assert.deepEqual([...(last()?.ids ?? [])], ["a"]);

    await act(async () => setTrackArmed("b", true));
    assert.equal(last()?.armed, true);
    assert.deepEqual([...(last()?.ids ?? [])], ["a", "b"]);

    await act(async () => pruneArmedTracks(["b"]));
    assert.equal(last()?.armed, false);
    assert.deepEqual([...(last()?.ids ?? [])], ["b"]);

    await act(async () => disarmAllTracks());
    assert.equal(last()?.armed, false);
    assert.equal(last()?.ids.size, 0);
  });

  it("does not re-render when the armed set is unchanged", async () => {
    setTrackArmed("a", true);
    await mount("a");
    const count = renders.length;
    await act(async () => setTrackArmed("a", true));
    await act(async () => pruneArmedTracks(["a", "z"]));
    assert.equal(renders.length, count);
  });

  it("stops listening once unmounted", async () => {
    await mount("a");
    await act(async () => root?.unmount());
    root = undefined;
    const count = renders.length;
    setTrackArmed("a", true);
    assert.equal(renders.length, count);
  });
});
