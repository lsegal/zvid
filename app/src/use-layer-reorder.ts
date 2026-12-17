import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { layerLandingTop, layerReorderAnnouncements } from "./layer-reorder.ts";
import {
  createLayerReorderController,
  type LiftedLayer,
} from "./use-layer-reorder-controller.ts";
import {
  attachPointerSession,
  getTouchMode,
} from "./use-layer-reorder-pointer.ts";
import {
  createSession,
  keyboardTargetIndex,
  type LayerRef,
  measureLayerRows,
  type Session,
} from "./use-layer-reorder-session.ts";

/**
 * Drag, keyboard and long-press reordering for the layer headers' grips, or
 * with their own `rowAttribute`, `gripAttribute` and `listClass`, the source
 * track labels'.
 * Rows (`[data-layer-row-id]` inside `listRef`) slide imperatively while a
 * layer is lifted, so dragging never re-renders the app; `onMove` commits
 * the drop as one change. The list and lifted row take their classes from
 * `listClassName` and `liftedLaneId`.
 */
export function useLayerReorder({
  lanes,
  listRef,
  scrollRef,
  getScrollTop,
  getScrollBottom,
  disabled = false,
  rowAttribute = "data-layer-row-id",
  gripAttribute = "data-layer-grip",
  listClass = "arrangement-lanes",
  onMove,
  onSelect,
}: {
  lanes: readonly LayerRef[];
  listRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  // Where the visible part of the list starts, below any sticky header.
  getScrollTop?: () => number | undefined;
  // And where it ends, above any sticky footer.
  getScrollBottom?: () => number | undefined;
  disabled?: boolean;
  // The data attributes marking each row and grip, and the list's class.
  rowAttribute?: string;
  gripAttribute?: string;
  listClass?: string;
  onMove: (laneId: string, targetIndex: number) => void;
  onSelect?: (laneId: string) => void;
}) {
  const sessionRef = useRef<Session | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const [lifted, setLifted] = useState<LiftedLayer>();
  const [announcement, setAnnouncement] = useState("");
  const latest = useRef({ onMove, onSelect, getScrollTop, getScrollBottom });
  latest.current = { onMove, onSelect, getScrollTop, getScrollBottom };
  const {
    paint,
    lift,
    clear,
    finish,
    retarget,
    followPointer,
    activatePointer,
  } = createLayerReorderController({
    sessionRef,
    indicatorRef,
    listRef,
    scrollRef,
    latest,
    laneCount: lanes.length,
    setLifted,
    setAnnouncement,
  });

  function measure(fromIndex: number) {
    return measureLayerRows(
      listRef.current,
      rowAttribute,
      lanes.length,
      fromIndex,
    );
  }

  function onPointerDown(
    event: ReactPointerEvent<HTMLElement>,
    lane: LayerRef,
    index: number,
  ) {
    if (
      disabled ||
      event.button !== 0 ||
      !event.isPrimary ||
      sessionRef.current
    ) {
      return;
    }

    const measured = measure(index);
    if (!measured) {
      return;
    }

    // Keeps a mouse press from selecting text or focusing elsewhere; the
    // header's click still selects the layer.
    if (event.pointerType !== "touch") {
      event.preventDefault();
    }

    const session = createSession(lane, index, measured, {
      mode: "pointer",
      pointerId: event.pointerId,
      startOffsetY: event.clientY - measured.list.getBoundingClientRect().top,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    });
    sessionRef.current = session;
    attachPointerSession(
      session,
      sessionRef,
      getTouchMode(event, gripAttribute),
      { finish, followPointer, activatePointer },
    );
  }

  // Enter picks up; Space always toggles playback (#745).
  function pickUp(
    event: ReactKeyboardEvent<HTMLElement>,
    lane: LayerRef,
    index: number,
  ) {
    if (event.key !== "Enter" || disabled || sessionRef.current) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const measured = measure(index);
    if (!measured) {
      return;
    }

    const next = createSession(lane, index, measured, {
      mode: "keyboard",
      pointerId: -1,
      startOffsetY: 0,
      startX: 0,
      startY: 0,
      active: true,
    });
    sessionRef.current = next;
    lift(next);
    latest.current.onSelect?.(lane.id);
    paint(next, 0);
    setAnnouncement(
      layerReorderAnnouncements.pickedUp(lane.name, index, lanes.length),
    );
  }

  // Enter drops, Escape and Tab cancel. Returns whether the key ended it.
  function endKeyboardLift(
    event: ReactKeyboardEvent<HTMLElement>,
    lane: LayerRef,
  ) {
    if (event.key === "Tab") {
      finish(false);
      return true;
    }
    if (event.key !== "Enter" && event.key !== "Escape") {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    finish(event.key === "Enter");
    if (event.key === "Enter") {
      // Reordering moves the row's DOM node, which can drop focus.
      refocus(lane.id);
    }
    return true;
  }

  function onKeyDown(
    event: ReactKeyboardEvent<HTMLElement>,
    lane: LayerRef,
    index: number,
  ) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    const session = sessionRef.current;
    if (session?.mode !== "keyboard") {
      pickUp(event, lane, index);
      return;
    }
    if (endKeyboardLift(event, lane)) {
      return;
    }

    const target = keyboardTargetIndex(event.key, session);
    if (target === undefined) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    retarget(session, target);
    // Announce every press, even against the top or bottom.
    if (target === session.targetIndex) {
      setAnnouncement(
        layerReorderAnnouncements.position(
          lane.name,
          target,
          session.rows.length,
        ),
      );
    }
    paint(
      session,
      layerLandingTop(session.boxes, session.fromIndex, target) -
        session.boxes[session.fromIndex].top,
    );
  }

  function refocus(laneId: string) {
    window.setTimeout(() => {
      listRef.current
        ?.querySelector<HTMLElement>(
          `[${gripAttribute}="${CSS.escape(laneId)}"]`,
        )
        ?.focus();
    }, 0);
  }

  function onBlur() {
    const session = sessionRef.current;
    if (session?.mode === "keyboard") {
      finish(false);
    }
  }

  // Another change to the layers (a collaborator, undo) cancels a lift,
  // since the rows it measured have moved.
  const laneKey = lanes.map((lane) => lane.id).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: laneKey is the trigger; finish reads refs only
  useEffect(() => {
    const session = sessionRef.current;
    if (session) {
      clear(session);
    }
  }, [laneKey, disabled]);

  // Nothing lingers if the list unmounts mid-drag.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleanup only
  useEffect(
    () => () => {
      const session = sessionRef.current;
      if (session) {
        clear(session);
      }
    },
    [],
  );

  // Memoized, with the grip handlers calling this render's, so the rows
  // that take it only re-render when a lift starts or ends.
  const handlersRef = useRef({ onBlur, onKeyDown, onPointerDown });
  handlersRef.current = { onBlur, onKeyDown, onPointerDown };
  return useMemo(
    () => ({
      liftedLaneId: lifted?.laneId,
      listClassName: lifted
        ? `${listClass}--reordering ${listClass}--reordering-${lifted.mode}`
        : "",
      announcement,
      indicatorRef,
      gripProps: (lane: LayerRef, index: number) => ({
        [gripAttribute]: lane.id,
        "aria-pressed": lifted?.laneId === lane.id,
        onBlur: () => handlersRef.current.onBlur(),
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) =>
          handlersRef.current.onKeyDown(event, lane, index),
        onPointerDown: (event: ReactPointerEvent<HTMLElement>) =>
          handlersRef.current.onPointerDown(event, lane, index),
      }),
    }),
    [announcement, gripAttribute, lifted, listClass],
  );
}
