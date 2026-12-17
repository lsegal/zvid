// The handlers that open the timeline's right-click menus.
import type { MouseEvent as ReactMouseEvent } from "react";
import { selectSourceTrack } from "../app/source-selection.ts";
import type { ArrangementClip, SourceSpan } from "../app/types.ts";
import { isInSelection } from "../clip-menu.ts";
import type { MenuPoint } from "../context-menu.ts";
import type { MenusInputs } from "./menus-inputs.ts";

// The pointer position, or below the element when the context-menu key or
// Shift+F10 opened the menu and reported no position.
function getMenuAnchor(event: ReactMouseEvent<HTMLElement>): MenuPoint {
  if (event.clientX || event.clientY) {
    return { x: event.clientX, y: event.clientY };
  }

  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: bounds.left, y: bounds.bottom };
}

export function createMenuOpeners({
  isInMultiSelection,
  pendingSelection,
  quarterPx,
  renamingLaneId,
  renamingSourceTrackId,
  selectLaneFromLabel,
  selectSource,
  selectedSourceSpan,
  setClipMenu,
  setPendingSelection,
  setSelectedClipId,
  setSelectedLaneId,
}: MenusInputs) {
  // Right-clicking a clip selects it (and so its layer) before the menu
  // opens, unless it is one of several selected: then the menu acts on them
  // all.
  function openArrangementClipMenu(
    event: ReactMouseEvent<HTMLElement>,
    clip: ArrangementClip,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setPendingSelection(null);
    if (!isInMultiSelection({ kind: "clip", id: clip.id })) {
      setSelectedClipId(clip.id);
    }
    setClipMenu({
      kind: "clip",
      clipId: clip.id,
      anchor: getMenuAnchor(event),
    });
  }

  // Right-clicking inside the uncommitted selection keeps it and opens the
  // selection menu; anywhere else on the lane clears it for the lane menu.
  function openLaneMenu(event: ReactMouseEvent<HTMLElement>, laneId: string) {
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const pointerQ = (event.clientX - bounds.left) / quarterPx;
    if (isInSelection(pendingSelection, laneId, pointerQ)) {
      setClipMenu({ kind: "selection", anchor: getMenuAnchor(event) });
      return;
    }

    setPendingSelection(null);
    setSelectedClipId(undefined);
    setSelectedLaneId(laneId);
    setClipMenu({ kind: "lane", laneId, anchor: getMenuAnchor(event) });
  }

  // Right-clicking a layer header, or the context-menu key on it, selects
  // the layer before the menu opens.
  function openLayerMenu(event: ReactMouseEvent<HTMLElement>, laneId: string) {
    event.preventDefault();
    event.stopPropagation();
    if (renamingLaneId === laneId) {
      return;
    }

    selectLaneFromLabel(laneId);
    setClipMenu({ kind: "layer", laneId, anchor: getMenuAnchor(event) });
  }

  function openAudioMenu(event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    setClipMenu({ kind: "audio", anchor: getMenuAnchor(event) });
  }

  function openSourceSpanMenu(
    event: ReactMouseEvent<HTMLElement>,
    span: SourceSpan,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setClipMenu({
      kind: "span",
      spanId: span.id,
      anchor: getMenuAnchor(event),
    });
  }

  // Right-clicking empty space in a source track's row keeps its selected
  // source clip, for the entries that act on one, and otherwise selects the
  // track. The menu remembers where in the row it was opened, inside the
  // row's left border.
  function openSourceLaneMenu(
    event: ReactMouseEvent<HTMLElement>,
    trackId: string,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget;
    const pointerQ =
      (event.clientX - row.getBoundingClientRect().left - row.clientLeft) /
      quarterPx;
    setPendingSelection(null);
    if (selectedSourceSpan?.sourceTrackId !== trackId) {
      selectSource(selectSourceTrack(trackId));
    }
    setClipMenu({
      kind: "source-lane",
      trackId,
      pointerQ,
      anchor: getMenuAnchor(event),
    });
  }

  function openSourceTrackMenu(
    event: ReactMouseEvent<HTMLElement>,
    trackId: string,
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (renamingSourceTrackId === trackId) {
      return;
    }

    setClipMenu({
      kind: "source-track",
      trackId,
      anchor: getMenuAnchor(event),
    });
  }

  return {
    openArrangementClipMenu,
    openLaneMenu,
    openLayerMenu,
    openAudioMenu,
    openSourceSpanMenu,
    openSourceLaneMenu,
    openSourceTrackMenu,
  };
}
