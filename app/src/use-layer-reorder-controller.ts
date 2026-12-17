// Lifting, moving and dropping a layer for use-layer-reorder.ts.
import type { RefObject } from "react";
import { getAutoScrollDelta } from "./fx-chain.ts";
import { layerDropIndex, layerReorderAnnouncements } from "./layer-reorder.ts";
import { paintLayerRows, type Session } from "./use-layer-reorder-session.ts";

export type LiftedLayer = { laneId: string; mode: Session["mode"] };

export type LayerReorderCallbacks = {
  onMove: (laneId: string, targetIndex: number) => void;
  onSelect?: (laneId: string) => void;
  getScrollTop?: () => number | undefined;
  getScrollBottom?: () => number | undefined;
};

export type LayerReorderControllerDeps = {
  sessionRef: { current: Session | null };
  indicatorRef: { current: HTMLDivElement | null };
  listRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  latest: { current: LayerReorderCallbacks };
  laneCount: number;
  setLifted: (lifted: LiftedLayer | undefined) => void;
  setAnnouncement: (announcement: string) => void;
};

export type LayerReorderController = ReturnType<
  typeof createLayerReorderController
>;

export function createLayerReorderController({
  sessionRef,
  indicatorRef,
  listRef,
  scrollRef,
  latest,
  laneCount,
  setLifted,
  setAnnouncement,
}: LayerReorderControllerDeps) {
  function paint(session: Session, offset: number) {
    paintLayerRows(session, offset, indicatorRef.current);
  }

  function announcePosition(session: Session, index: number) {
    setAnnouncement(
      layerReorderAnnouncements.position(
        session.lane.name,
        index,
        session.rows.length,
      ),
    );
  }

  function lift(session: Session) {
    if (session.mode === "pointer") {
      document.body.classList.add("layer-reorder-dragging");
    }
    setLifted({ laneId: session.lane.id, mode: session.mode });
  }

  function clear(session: Session) {
    cancelAnimationFrame(session.frame);
    window.clearTimeout(session.longPress);
    session.endPointer?.();
    for (const row of session.rows) {
      row.style.transform = "";
    }
    document.body.classList.remove("layer-reorder-dragging");
    if (indicatorRef.current) {
      indicatorRef.current.hidden = true;
    }
    if (sessionRef.current === session) {
      sessionRef.current = null;
    }
    setLifted(undefined);
  }

  // Announces the drop of an active lift and, with `commit`, moves the layer.
  function drop(session: Session, commit: boolean) {
    const { lane, fromIndex, targetIndex } = session;
    if (!commit) {
      setAnnouncement(layerReorderAnnouncements.canceled(lane.name));
      return;
    }

    setAnnouncement(
      layerReorderAnnouncements.dropped(lane.name, targetIndex, laneCount),
    );
    if (targetIndex !== fromIndex) {
      latest.current.onMove(lane.id, targetIndex);
    }
    latest.current.onSelect?.(lane.id);
  }

  function finish(commit: boolean) {
    const session = sessionRef.current;
    if (session) {
      clear(session);
      if (session.active) {
        drop(session, commit);
      }
    }
  }

  function retarget(session: Session, targetIndex: number) {
    if (targetIndex !== session.targetIndex) {
      session.targetIndex = targetIndex;
      announcePosition(session, targetIndex);
    }
  }

  function followPointer(session: Session) {
    const list = listRef.current;
    if (!list) {
      return;
    }

    const offset =
      session.lastY - list.getBoundingClientRect().top - session.startOffsetY;
    const box = session.boxes[session.fromIndex];
    retarget(
      session,
      layerDropIndex(
        session.boxes,
        session.fromIndex,
        box.top + offset + box.height / 2,
      ),
    );
    paint(session, offset);
  }

  function autoScroll() {
    const session = sessionRef.current;
    const scroller = scrollRef.current;
    if (!session?.active || !scroller) {
      return;
    }

    const rect = scroller.getBoundingClientRect();
    const top = Math.max(rect.top, latest.current.getScrollTop?.() ?? rect.top);
    const bottom = Math.min(
      rect.bottom,
      latest.current.getScrollBottom?.() ?? rect.bottom,
    );
    const delta = getAutoScrollDelta(session.lastY, top, bottom);
    if (delta) {
      const before = scroller.scrollTop;
      scroller.scrollTop += delta;
      if (scroller.scrollTop !== before) {
        followPointer(session);
      }
    }
    session.frame = requestAnimationFrame(autoScroll);
  }

  function activatePointer(session: Session) {
    session.active = true;
    lift(session);
    latest.current.onSelect?.(session.lane.id);
    announcePosition(session, session.fromIndex);
    followPointer(session);
    session.frame = requestAnimationFrame(autoScroll);
  }

  return {
    paint,
    lift,
    clear,
    finish,
    retarget,
    followPointer,
    activatePointer,
  };
}
