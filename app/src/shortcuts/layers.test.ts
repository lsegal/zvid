import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { ArrangementClip, Lane } from "../app/types.ts";
import { stepLayerShortcut } from "./layers.ts";
import type { ShortcutContext } from "./types.ts";

// The shortcut reads document.activeElement, the timeline scroller's
// contains/querySelector, and CSS.escape, none of which node provides.
class FakeElement {
  isContentEditable = false;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  focused = 0;
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  append(...children: FakeElement[]) {
    this.children.push(...children);
  }
  contains(other: FakeElement): boolean {
    return (
      other === this || this.children.some((child) => child.contains(other))
    );
  }
  // Supports only the [name="value"] selectors the shortcut builds.
  querySelector(selector: string): FakeElement | null {
    const match = /^\[([\w-]+)="(.*)"\]$/.exec(selector);
    assert.ok(match, `unsupported selector ${selector}`);
    const value = match[2].replace(/\\(.)/g, "$1");
    for (const child of this.children) {
      if (child.attributes.get(match[1]) === value) {
        return child;
      }
      const found = child.querySelector(selector);
      if (found) {
        return found;
      }
    }
    return null;
  }
  focus() {
    this.focused += 1;
    fakeDocument.activeElement = this;
  }
}

const fakeDocument: { body: FakeElement; activeElement: FakeElement | null } = {
  body: new FakeElement(),
  activeElement: null,
};
const escaped: string[] = [];

Object.assign(globalThis, {
  document: fakeDocument,
  CSS: {
    escape(value: string) {
      escaped.push(value);
      return value.replace(/"/g, '\\"');
    },
  },
  HTMLElement: FakeElement,
  HTMLInputElement: class extends FakeElement {},
  HTMLTextAreaElement: class extends FakeElement {},
  HTMLSelectElement: class extends FakeElement {},
});

type FakeKeyEvent = {
  key: string;
  target: unknown;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  preventDefault: () => void;
};

function press(key: string, defaultPrevented = false) {
  const event: FakeKeyEvent = {
    key,
    target: fakeDocument.activeElement,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    defaultPrevented,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event as FakeKeyEvent & KeyboardEvent;
}

const lanes = [{ id: "lane-1" }, { id: "lane-2" }, { id: "lane-3" }] as Lane[];

function laneLabel(id: string) {
  const label = new FakeElement();
  label.setAttribute("data-lane-label-id", id);
  return label;
}

let selected: (string | undefined)[];
let timelineScroll: FakeElement;

function context(overrides: Partial<ShortcutContext> = {}) {
  return {
    fxLaneId: "lane-2",
    lanes,
    selectedClip: undefined,
    dragState: null,
    timelineDragState: null,
    setSelectedLaneId: (id: string | undefined) => {
      selected.push(id);
    },
    timelineScrollRef: { current: timelineScroll },
    ...overrides,
  } as unknown as ShortcutContext;
}

function run(event: KeyboardEvent, ctx = context()) {
  if (stepLayerShortcut.when?.(ctx, event) ?? true) {
    stepLayerShortcut.run(ctx, event);
  }
  return event;
}

describe("stepLayerShortcut", () => {
  beforeEach(() => {
    selected = [];
    escaped.length = 0;
    timelineScroll = new FakeElement();
    fakeDocument.activeElement = fakeDocument.body;
  });

  it("binds Up and Down", () => {
    assert.deepEqual(stepLayerShortcut.keys, ["ArrowUp", "ArrowDown"]);
  });

  it("selects the layer above on Up and below on Down", () => {
    const up = run(press("ArrowUp"));
    const down = run(press("ArrowDown"));
    assert.deepEqual(selected, ["lane-1", "lane-3"]);
    assert.equal(up.defaultPrevented, true);
    assert.equal(down.defaultPrevented, true);
  });

  it("stays on the first and last layers at the bounds", () => {
    run(press("ArrowUp"), context({ fxLaneId: "lane-1" }));
    run(press("ArrowDown"), context({ fxLaneId: "lane-3" }));
    assert.deepEqual(selected, ["lane-1", "lane-3"]);
  });

  it("selects the first or last layer when none is selected", () => {
    run(press("ArrowDown"), context({ fxLaneId: undefined }));
    run(press("ArrowUp"), context({ fxLaneId: "removed" }));
    assert.deepEqual(selected, ["lane-1", "lane-3"]);
  });

  it("does nothing without layers", () => {
    const event = run(press("ArrowDown"), context({ lanes: [] }));
    assert.deepEqual(selected, []);
    assert.equal(event.defaultPrevented, false);
  });

  it("does nothing while a clip is selected", () => {
    const event = run(
      press("ArrowUp"),
      context({ selectedClip: { id: "clip-1" } as ArrangementClip }),
    );
    assert.deepEqual(selected, []);
    assert.equal(event.defaultPrevented, false);
  });

  it("leaves the arrows to another focused panel", () => {
    fakeDocument.activeElement = new FakeElement();
    const event = run(press("ArrowDown"));
    assert.deepEqual(selected, []);
    assert.equal(event.defaultPrevented, false);
  });

  it("leaves the arrows to another panel when the timeline is unmounted", () => {
    fakeDocument.activeElement = new FakeElement();
    const event = run(
      press("ArrowDown"),
      context({ timelineScrollRef: { current: null } }),
    );
    assert.deepEqual(selected, []);
    assert.equal(event.defaultPrevented, false);
  });

  it("steps when nothing has focus", () => {
    fakeDocument.activeElement = null;
    run(press("ArrowDown"));
    assert.deepEqual(selected, ["lane-3"]);
  });

  it("steps from an element inside the timeline without moving focus", () => {
    const clipButton = new FakeElement();
    const next = laneLabel("lane-3");
    timelineScroll.append(clipButton, next);
    fakeDocument.activeElement = clipButton;
    run(press("ArrowDown"));
    assert.deepEqual(selected, ["lane-3"]);
    assert.equal(next.focused, 0);
    assert.equal(fakeDocument.activeElement, clipButton);
  });

  it("moves focus to the next lane label when a label has focus", () => {
    const current = laneLabel("lane-2");
    const above = laneLabel("lane-1");
    const row = new FakeElement();
    row.append(current);
    timelineScroll.append(above, row);
    fakeDocument.activeElement = current;
    run(press("ArrowUp"));
    assert.deepEqual(selected, ["lane-1"]);
    assert.deepEqual(escaped, ["lane-1"]);
    assert.equal(above.focused, 1);
    assert.equal(fakeDocument.activeElement, above);
  });

  it("escapes the lane id in the label selector", () => {
    const quoted = [{ id: 'lane-"a"' }, { id: "lane-2" }] as Lane[];
    const current = laneLabel("lane-2");
    const target = laneLabel('lane-"a"');
    timelineScroll.append(target, current);
    fakeDocument.activeElement = current;
    run(press("ArrowUp"), context({ lanes: quoted }));
    assert.deepEqual(escaped, ['lane-"a"']);
    assert.equal(target.focused, 1);
  });

  it("keeps focus when the next lane label is not rendered", () => {
    const current = laneLabel("lane-2");
    timelineScroll.append(current);
    fakeDocument.activeElement = current;
    run(press("ArrowDown"));
    assert.deepEqual(selected, ["lane-3"]);
    assert.equal(fakeDocument.activeElement, current);
  });

  it("is blocked by a key another control already handled", () => {
    run(press("ArrowDown", true));
    assert.deepEqual(selected, []);
  });

  it("is blocked while dragging", () => {
    run(press("ArrowDown"), context({ dragState: {} as never }));
    run(press("ArrowDown"), context({ timelineDragState: {} as never }));
    assert.deepEqual(selected, []);
  });
});
