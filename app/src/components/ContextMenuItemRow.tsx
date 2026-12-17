// One item in an open right-click menu (ContextMenu.tsx): its swatch,
// label, shortcut hint, and the chevron of a submenu.

import { ChevronRightIcon } from "@heroicons/react/24/solid";
import type { ContextMenuItem } from "../context-menu";

type ContextMenuItemRowProps = {
  entry: ContextMenuItem;
  /** The element id the menu's aria-activedescendant points at. */
  id: string;
  index: number;
  highlighted: boolean;
  /** Whether the item's submenu is open. */
  expanded: boolean;
  onClick: () => void;
  onPointerEnter: () => void;
};

export function ContextMenuItemRow({
  entry,
  id,
  index,
  highlighted,
  expanded,
  onClick,
  onPointerEnter,
}: ContextMenuItemRowProps) {
  const hasSubmenu = Boolean(entry.submenu);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the menu, which points at this item with aria-activedescendant
    // biome-ignore lint/a11y/useKeyWithClickEvents: the menu handles keys for every item
    <div
      aria-disabled={entry.disabled || undefined}
      aria-expanded={hasSubmenu ? expanded : undefined}
      aria-haspopup={hasSubmenu ? "menu" : undefined}
      className="context-menu__item"
      data-disabled={entry.disabled ? "" : undefined}
      data-highlighted={highlighted ? "" : undefined}
      data-menu-index={index}
      id={id}
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      role="menuitem"
      title={entry.title}
    >
      {entry.swatch ? (
        <span
          aria-hidden="true"
          className="context-menu__swatch"
          style={{ backgroundColor: entry.swatch }}
        />
      ) : null}
      <span className="context-menu__label">{entry.label}</span>
      {entry.shortcut ? (
        <span className="context-menu__shortcut">{entry.shortcut}</span>
      ) : null}
      {hasSubmenu ? (
        <ChevronRightIcon
          aria-hidden="true"
          className="context-menu__chevron"
        />
      ) : null}
    </div>
  );
}
