// The effects behind an open right-click menu (ContextMenu.tsx): giving
// focus back once it closes, closing it from outside, placing each open
// level inside the viewport, and focusing the deepest level.

import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import {
  type ContextMenuPath,
  type MenuPoint,
  placeContextMenu,
  placeSubmenu,
} from "../context-menu";

type PanelRefs = RefObject<Array<HTMLDivElement | null>>;

// Return focus to where it was once the menu is gone, unless the user
// already moved it somewhere else (such as by clicking another control).
export function useRestoreMenuFocus(
  onCloseFocusRef: RefObject<(() => boolean) | undefined>,
) {
  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      window.setTimeout(() => {
        if (onCloseFocusRef.current?.()) {
          return;
        }

        const active = document.activeElement;
        if (!active || active === document.body) {
          previous?.focus();
        }
      }, 0);
    };
  }, [onCloseFocusRef]);
}

// Scrolling closes the menu when the user does it (wheel or touch), not
// when the app scrolls the timeline itself, such as to follow playback.
export function useCloseMenuFromOutside(
  rootRef: RefObject<HTMLDivElement | null>,
  onCloseRef: RefObject<() => void>,
) {
  useEffect(() => {
    const close = () => onCloseRef.current();
    const closeOutside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        close();
      }
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("wheel", closeOutside, {
      capture: true,
      passive: true,
    });
    document.addEventListener("touchmove", closeOutside, {
      capture: true,
      passive: true,
    });
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("wheel", closeOutside, true);
      document.removeEventListener("touchmove", closeOutside, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [rootRef, onCloseRef]);
}

// Where a submenu goes beside the item in the level above that opened it,
// or undefined while that item is not rendered.
function placeSubmenuLevel(
  panels: Array<HTMLDivElement | null>,
  level: number,
  parentIndex: number,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const parentPanel = panels[level - 1];
  const parentItem = parentPanel?.querySelector(
    `[data-menu-index="${parentIndex}"]`,
  );
  if (!parentPanel || !parentItem) {
    return undefined;
  }

  const padding =
    Number.parseFloat(getComputedStyle(parentPanel).paddingTop) || 0;
  return placeSubmenu(
    parentItem.getBoundingClientRect(),
    size,
    viewport,
    padding,
  );
}

// Measure each open level and place it inside the viewport: the root at
// the anchor, each submenu beside the item that opened it.
function measureLevels(
  panels: Array<HTMLDivElement | null>,
  anchor: MenuPoint,
  path: ContextMenuPath,
) {
  const viewport = {
    width: document.documentElement.clientWidth || window.innerWidth,
    height: document.documentElement.clientHeight || window.innerHeight,
  };
  const next: MenuPoint[] = [];
  for (let level = 0; level < path.length; level += 1) {
    const panel = panels[level];
    if (!panel) {
      break;
    }

    const size = { width: panel.offsetWidth, height: panel.offsetHeight };
    const point =
      level === 0
        ? placeContextMenu(anchor, size, viewport)
        : placeSubmenuLevel(panels, level, path[level - 1], size, viewport);
    if (!point) {
      break;
    }
    next.push(point);
  }
  return next;
}

function samePoints(
  current: Array<MenuPoint | undefined>,
  next: Array<MenuPoint | undefined>,
) {
  return (
    current.length === next.length &&
    current.every(
      (point, index) =>
        point?.x === next[index]?.x && point?.y === next[index]?.y,
    )
  );
}

/** Where each open level of the menu sits, once it has been measured. */
export function useMenuPositions(
  panelRefs: PanelRefs,
  anchor: MenuPoint,
  path: ContextMenuPath,
) {
  const [positions, setPositions] = useState<Array<MenuPoint | undefined>>([]);
  const openLevels = path.length;
  const pathKey = path.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measures when a level opens or closes
  useLayoutEffect(() => {
    const next = measureLevels(panelRefs.current, anchor, path);
    setPositions((current) => (samePoints(current, next) ? current : next));
  }, [anchor, openLevels, pathKey]);
  return positions;
}

// Keyboard focus follows the deepest open level. It waits a tick because
// the right-click that opened the menu can still focus its own target.
export function useFocusDeepestLevel(
  panelRefs: PanelRefs,
  openLevels: number,
  deepestPositioned: boolean,
) {
  useEffect(() => {
    if (!deepestPositioned) {
      return;
    }

    const timeout = window.setTimeout(() => {
      panelRefs.current[openLevels - 1]?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [panelRefs, deepestPositioned, openLevels]);
}
