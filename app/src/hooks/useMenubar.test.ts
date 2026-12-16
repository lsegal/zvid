import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { act, createElement, type KeyboardEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { menubarNeighbor, useMenubar } from "./useMenubar.ts";

const MENUS = ["file", "edit", "help"] as const;
type MenuId = (typeof MENUS)[number];

describe("menubarNeighbor", () => {
  it("moves right and left between adjacent menus", () => {
    assert.equal(menubarNeighbor(MENUS, "file", "ArrowRight"), "edit");
    assert.equal(menubarNeighbor(MENUS, "edit", "ArrowRight"), "help");
    assert.equal(menubarNeighbor(MENUS, "help", "ArrowLeft"), "edit");
  });

  it("wraps around at both ends", () => {
    assert.equal(menubarNeighbor(MENUS, "help", "ArrowRight"), "file");
    assert.equal(menubarNeighbor(MENUS, "file", "ArrowLeft"), "help");
  });

  it("ignores other keys", () => {
    assert.equal(menubarNeighbor(MENUS, "file", "ArrowDown"), undefined);
    assert.equal(menubarNeighbor(MENUS, "file", "Enter"), undefined);
  });
});

// React DOM renders a component that returns null without touching the DOM,
// so a stub container and the few globals its update path reads are enough
// to drive the real hook through state updates under the node test runner.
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

type Menu = ReturnType<typeof useMenubar<MenuId>>;

let root: Root | undefined;
let menu: Menu;

async function renderMenubar() {
  function Menubar() {
    menu = useMenubar(MENUS);
    return null;
  }
  root = createRoot(stubContainer());
  await act(async () => root?.render(createElement(Menubar)));
}

// Runs a handler and lets React re-render, so `menu` reflects the result.
async function update(run: () => void) {
  await act(async () => run());
}

function openIds() {
  return MENUS.filter((id) => menu(id).root.open);
}

function keyEvent(key: string, defaultPrevented = false) {
  const event = {
    key,
    defaultPrevented,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
}

function asKeyboardEvent(event: ReturnType<typeof keyEvent>) {
  return event as unknown as KeyboardEvent;
}

function fakeTrigger() {
  const trigger = { focused: 0, focus: () => trigger.focused++ };
  return trigger;
}

function registerTriggers() {
  const triggers = {
    file: fakeTrigger(),
    edit: fakeTrigger(),
    help: fakeTrigger(),
  };
  for (const id of MENUS) {
    menu(id).trigger.ref(triggers[id] as unknown as HTMLElement);
  }
  return triggers;
}

function closeAutoFocus() {
  let prevented = false;
  const event = {
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as Event;
  return { event, prevented: () => prevented };
}

describe("useMenubar", () => {
  beforeEach(async () => {
    root?.unmount();
    await renderMenubar();
  });

  after(() => root?.unmount());

  it("starts closed with the first trigger as the only tab stop", () => {
    assert.deepEqual(openIds(), []);
    assert.equal(menu("file").root.modal, false);
    assert.equal(menu("file").trigger.role, "menuitem");
    assert.deepEqual(
      MENUS.map((id) => menu(id).trigger.tabIndex),
      [0, -1, -1],
    );
  });

  it("opens a menu and moves the tab stop to it", async () => {
    await update(() => menu("edit").root.onOpenChange(true));

    assert.deepEqual(openIds(), ["edit"]);
    assert.deepEqual(
      MENUS.map((id) => menu(id).trigger.tabIndex),
      [-1, 0, -1],
    );
  });

  it("closes the open menu but ignores a stale close from another menu", async () => {
    await update(() => menu("file").root.onOpenChange(true));
    await update(() => menu("help").root.onOpenChange(true));
    // Radix reports the previous menu closing after the switch.
    await update(() => menu("file").root.onOpenChange(false));
    assert.deepEqual(openIds(), ["help"]);

    await update(() => menu("help").root.onOpenChange(false));
    assert.deepEqual(openIds(), []);
    assert.equal(menu("help").trigger.tabIndex, 0);
  });

  it("moves the tab stop to a focused trigger", async () => {
    await update(() => menu("help").trigger.onFocus());

    assert.deepEqual(
      MENUS.map((id) => menu(id).trigger.tabIndex),
      [-1, -1, 0],
    );
    assert.deepEqual(openIds(), []);
  });

  it("switches menus on hover only while another menu is open", async () => {
    await update(() => menu("edit").trigger.onPointerEnter());
    assert.deepEqual(openIds(), []);

    await update(() => menu("file").root.onOpenChange(true));
    await update(() => menu("file").trigger.onPointerEnter());
    assert.deepEqual(openIds(), ["file"]);

    await update(() => menu("edit").trigger.onPointerEnter());
    assert.deepEqual(openIds(), ["edit"]);
    assert.equal(menu("edit").trigger.tabIndex, 0);
  });

  it("moves focus between triggers with Left and Right", () => {
    const triggers = registerTriggers();

    const right = keyEvent("ArrowRight");
    menu("file").trigger.onKeyDown(asKeyboardEvent(right));
    assert.equal(right.defaultPrevented, true);
    assert.equal(triggers.edit.focused, 1);

    const left = keyEvent("ArrowLeft");
    menu("file").trigger.onKeyDown(asKeyboardEvent(left));
    assert.equal(left.defaultPrevented, true);
    assert.equal(triggers.help.focused, 1);

    const down = keyEvent("ArrowDown");
    menu("file").trigger.onKeyDown(asKeyboardEvent(down));
    assert.equal(down.defaultPrevented, false);
    assert.deepEqual(
      MENUS.map((id) => triggers[id].focused),
      [0, 1, 1],
    );
  });

  it("forgets unmounted triggers", () => {
    const triggers = registerTriggers();
    menu("edit").trigger.ref(null);

    const right = keyEvent("ArrowRight");
    menu("file").trigger.onKeyDown(asKeyboardEvent(right));
    assert.equal(right.defaultPrevented, true);
    assert.equal(triggers.edit.focused, 0);
  });

  it("opens the neighboring menu with Left and Right inside a menu", async () => {
    await update(() => menu("file").root.onOpenChange(true));

    const right = keyEvent("ArrowRight");
    await update(() => menu("file").content.onKeyDown(asKeyboardEvent(right)));
    assert.equal(right.defaultPrevented, true);
    assert.deepEqual(openIds(), ["edit"]);

    const left = keyEvent("ArrowLeft");
    await update(() => menu("edit").content.onKeyDown(asKeyboardEvent(left)));
    assert.deepEqual(openIds(), ["file"]);
    assert.equal(menu("file").trigger.tabIndex, 0);
  });

  it("leaves arrow keys a submenu claimed, and other keys, alone", async () => {
    await update(() => menu("file").root.onOpenChange(true));

    const claimed = keyEvent("ArrowRight", true);
    await update(() =>
      menu("file").content.onKeyDown(asKeyboardEvent(claimed)),
    );
    const down = keyEvent("ArrowDown");
    await update(() => menu("file").content.onKeyDown(asKeyboardEvent(down)));

    assert.equal(down.defaultPrevented, false);
    assert.deepEqual(openIds(), ["file"]);
  });

  it("keeps focus in the next menu when switching, but restores it on close", async () => {
    await update(() => menu("file").root.onOpenChange(true));
    await update(() => menu("edit").trigger.onPointerEnter());
    const switching = closeAutoFocus();
    menu("file").content.onCloseAutoFocus(switching.event);
    assert.equal(switching.prevented(), true);

    await update(() => menu("edit").root.onOpenChange(false));
    const closing = closeAutoFocus();
    menu("edit").content.onCloseAutoFocus(closing.event);
    assert.equal(closing.prevented(), false);
  });
});
