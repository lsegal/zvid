// What pressing an arrangement clip card (ClipCard.tsx) does: a trim
// handle starts trimming its edge, and the body selects the clip and
// starts moving it, its group, or a Ctrl/Cmd-drag duplicate.

import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";
import type { ArrangementClip, DragState } from "../../app/types.ts";
import { isClipJumpPress } from "../../clip-jump.ts";
import { isContextMenuPress } from "../../context-menu.ts";
import type { ClipCardContext } from "./ClipCard";

type ClipCardPressOptions = Pick<
  ClipCardContext,
  | "selectedClipIds"
  | "selectedSourceSpanIds"
  | "shortcutLabels"
  | "setPendingSelection"
  | "setDragPreviewClips"
  | "setSelectedClipId"
  | "setDragState"
> & {
  clip: ArrangementClip;
  durationQ: number;
  selected: boolean;
  // One of several selected clips and source clips, which a drag moves
  // together (#1470, #1483).
  inGroup: boolean;
};

type MoveDrag = Extract<DragState, { kind: "move" }>;

const duplicateId = () => `window-${crypto.randomUUID()}`;

// The move a press on the body starts, and whether it selects the clip
// right away.
function startMove(
  event: ReactPointerEvent<HTMLButtonElement>,
  {
    clip,
    durationQ,
    selected,
    inGroup,
    selectedClipIds,
    selectedSourceSpanIds,
    shortcutLabels,
  }: ClipCardPressOptions,
): { drag: MoveDrag; select: boolean } {
  const duplicateOnDrag = event.ctrlKey || event.metaKey;
  const dragClipId = duplicateOnDrag ? duplicateId() : clip.id;
  // A Shift-click adds the clip to the selection or takes it out
  // on release, and a click on a selected clip takes it out;
  // dragging still moves it, or the whole selection (#1481).
  const toggleOnClick = (event.shiftKey || selected) && !duplicateOnDrag;
  // Selected source clips move with it, but are not duplicated.
  const spanGroup =
    inGroup && !duplicateOnDrag && selectedSourceSpanIds?.size
      ? [...selectedSourceSpanIds]
      : undefined;
  // The other selected clips move, or duplicate, along with it.
  const group =
    inGroup && (selectedClipIds.size > 1 || spanGroup)
      ? [...selectedClipIds]
          .filter((id) => id !== clip.id)
          .map((id) => ({
            sourceClipId: id,
            clipId: duplicateOnDrag ? duplicateId() : id,
          }))
      : undefined;
  return {
    select: !toggleOnClick && !group,
    drag: {
      kind: "move",
      pointerId: event.pointerId,
      clipId: dragClipId,
      sourceClipId: clip.id,
      pointerStartX: event.clientX,
      originStartQ: clip.startQ,
      originDurationQ: durationQ,
      originLaneId: clip.laneId,
      duplicateOnDrag,
      jumpOnClick: isClipJumpPress(event, shortcutLabels.mac),
      toggleOnClick,
      group,
      spanGroup,
    },
  };
}

// Whether a click on the body comes from the press `pressedId` the body
// already handled.
function isHandledPress(
  event: ReactMouseEvent<HTMLButtonElement>,
  pressedId: number | null,
) {
  if (pressedId === null) {
    return false;
  }
  const native: Partial<PointerEvent> = event.nativeEvent;
  return native.pointerId !== undefined
    ? native.pointerId === pressedId
    : event.detail > 0;
}

export function useClipCardPresses(options: ClipCardPressOptions) {
  const {
    clip,
    durationQ,
    inGroup,
    shortcutLabels,
    setPendingSelection,
    setDragPreviewClips,
    setSelectedClipId,
    setDragState,
  } = options;
  // The pointer that last pressed the body, whose click it already handled.
  const pressRef = useRef<number | null>(null);

  // Takes the press for the card itself, or leaves a right-click, or
  // Ctrl-click on macOS, to open the menu instead.
  const takePress = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const taken = !isContextMenuPress(event, shortcutLabels.mac);
    if (taken) {
      event.preventDefault();
      event.stopPropagation();
      setPendingSelection(null);
      setDragPreviewClips(null);
    }
    return taken;
  };

  // Pressing a trim handle selects the clip and starts trimming that edge.
  const startTrim = (
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: "resize-start" | "resize-end",
  ) => {
    if (takePress(event)) {
      setSelectedClipId(clip.id);
      setDragState({
        kind,
        pointerId: event.pointerId,
        clipId: clip.id,
        pointerStartX: event.clientX,
        originStartQ: clip.startQ,
        originDurationQ: durationQ,
      });
    }
  };

  const pressBody = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (takePress(event)) {
      pressRef.current = event.pointerId;
      const { drag, select } = startMove(event, options);
      if (select) {
        setSelectedClipId(drag.clipId);
      }
      setDragState(drag);
    }
  };

  // A press on the body already selected or toggled the clip on
  // release (useClipDrag). Touch taps, which the touch gestures
  // keep from pressing it, and the keyboard select it here.
  const clickBody = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const pressed = isHandledPress(event, pressRef.current);
    pressRef.current = null;
    // A Shift-click toggles the clip on release instead (useClipDrag),
    // and one of several selected clips keeps the selection.
    if (!pressed && !event.shiftKey && !inGroup) {
      setPendingSelection(null);
      // Selecting never moves the playhead.
      setSelectedClipId(clip.id);
    }
  };

  return { startTrim, pressBody, clickBody };
}
