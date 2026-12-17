import {
  type KeyboardEvent as ReactKeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type ContextMenuEntry,
  type ContextMenuItem,
  type ContextMenuPath,
  getLevelEntries,
  handleMenuKey,
  hoverMenuPath,
  type MenuPoint,
} from "../context-menu";
import { useShellKind } from "../hooks/useShellKind.ts";
import { isPhoneShell } from "../mobile/shell-kind.ts";
import { ContextMenuItemRow } from "./ContextMenuItemRow";
import "./context-menu.css";
import {
  useCloseMenuFromOutside,
  useFocusDeepestLevel,
  useMenuPositions,
  useRestoreMenuFocus,
} from "./context-menu-effects.ts";
import { MenuSheet } from "./mobile/MenuSheet";
import { positionKey } from "./position-key.ts";

export type {
  ContextMenuEntry,
  ContextMenuItem,
  MenuPoint,
} from "../context-menu";

type ContextMenuProps = {
  // Viewport point the menu opens at, or null while it is closed. A new
  // object reopens the menu there.
  anchor: MenuPoint | null;
  entries: ContextMenuEntry[];
  label: string;
  onClose: () => void;
  // Runs once the menu has closed. Return true when it moved focus itself;
  // otherwise focus goes back to the element that had it before opening.
  onCloseFocus?: () => boolean;
};

/**
 * A right-click menu with shortcut hints, separators, disabled items and
 * hover- or keyboard-opened submenus. It stays inside the viewport and
 * closes on Escape, an outside click, scrolling or leaving the window.
 * On a phone it opens as a bottom sheet instead (#1198).
 */
export function ContextMenu({ anchor, ...props }: ContextMenuProps) {
  const phone = isPhoneShell(useShellKind());
  if (phone) {
    return (
      <MenuSheet
        entries={props.entries}
        label={props.label}
        onClose={props.onClose}
        open={anchor !== null}
      />
    );
  }
  if (!anchor || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <OpenContextMenu anchor={anchor} {...props} />,
    document.body,
  );
}

function OpenContextMenu({
  anchor,
  entries,
  label,
  onClose,
  onCloseFocus,
}: ContextMenuProps & { anchor: MenuPoint }) {
  const baseId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [path, setPath] = useState<ContextMenuPath>([-1]);
  const onCloseRef = useRef(onClose);
  const onCloseFocusRef = useRef(onCloseFocus);
  onCloseRef.current = onClose;
  onCloseFocusRef.current = onCloseFocus;

  // Reopening at a new point starts over with nothing highlighted.
  useLayoutEffect(() => {
    void anchor;
    setPath([-1]);
  }, [anchor]);

  useRestoreMenuFocus(onCloseFocusRef);
  useCloseMenuFromOutside(rootRef, onCloseRef);
  const positions = useMenuPositions(panelRefs, anchor, path);
  const openLevels = path.length;
  useFocusDeepestLevel(
    panelRefs,
    openLevels,
    positions[openLevels - 1] !== undefined,
  );

  function activate(item: ContextMenuItem) {
    onCloseRef.current();
    item.onSelect?.();
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const result = handleMenuKey(entries, path, event.key);
    // Keep app shortcuts (arrows move the playhead, Delete removes the clip)
    // away from the open menu.
    event.stopPropagation();
    if (result.type === "ignore") {
      return;
    }

    event.preventDefault();
    if (result.type === "close") {
      onCloseRef.current();
    } else if (result.type === "activate") {
      activate(result.item);
    } else {
      setPath(result.path);
    }
  }

  const levels = Array.from({ length: openLevels }, (_, level) =>
    getLevelEntries(entries, path, level),
  );

  return (
    <div className="context-menu-layer" ref={rootRef}>
      {levels.map((levelEntries, level) => {
        if (!levelEntries) {
          return null;
        }

        const position = positions[level];
        const active = path[level] ?? -1;
        const parentLabel =
          level > 0
            ? (getLevelEntries(entries, path, level - 1)?.[path[level - 1]] as
                | ContextMenuItem
                | undefined)
            : undefined;
        return (
          <div
            aria-activedescendant={
              active >= 0 ? `${baseId}-${level}-${active}` : undefined
            }
            aria-label={parentLabel?.label ?? label}
            className="context-menu"
            key={positionKey(level)}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={handleKeyDown}
            onPointerLeave={() => {
              // Leaving a panel clears its highlight but keeps an open
              // submenu open, so the pointer can travel into it.
              if (path.length === level + 1) {
                setPath([...path.slice(0, level), -1]);
              }
            }}
            ref={(element) => {
              panelRefs.current[level] = element;
            }}
            role="menu"
            style={{
              left: position?.x ?? anchor.x,
              top: position?.y ?? anchor.y,
              visibility: position ? undefined : "hidden",
            }}
            tabIndex={-1}
          >
            {levelEntries.map((entry, index) => {
              if (entry.type === "separator") {
                return (
                  <hr
                    className="context-menu__separator"
                    key={positionKey(index, "separator-")}
                  />
                );
              }

              const highlighted = index === active;
              return (
                <ContextMenuItemRow
                  entry={entry}
                  expanded={highlighted && path[level + 1] !== undefined}
                  highlighted={highlighted}
                  id={`${baseId}-${level}-${index}`}
                  index={index}
                  key={entry.id}
                  onClick={() => {
                    if (entry.disabled) {
                      return;
                    }
                    if (entry.submenu) {
                      setPath(hoverMenuPath(entries, path, level, index));
                      return;
                    }
                    activate(entry);
                  }}
                  onPointerEnter={() =>
                    setPath(hoverMenuPath(entries, path, level, index))
                  }
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
