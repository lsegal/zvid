// The state of one layer reorder (use-layer-reorder.ts) and the row
// measuring and painting it does.
import {
  type LayerRowBox,
  layerLandingTop,
  layerRowShift,
  stepLayerIndex,
} from "./layer-reorder.ts";

// The lifted row grows by this much.
const LIFT_SCALE = 1.01;

export type LayerRef = { id: string; name: string };

export type Session = {
  lane: LayerRef;
  fromIndex: number;
  targetIndex: number;
  mode: "pointer" | "keyboard";
  rows: HTMLElement[];
  boxes: LayerRowBox[];
  pointerId: number;
  // The pointer's offset into the list when the drag started, so the row
  // follows it however far the list scrolls.
  startOffsetY: number;
  startX: number;
  startY: number;
  lastY: number;
  active: boolean;
  frame: number;
  longPress: number;
  endPointer?: () => void;
};

export type MeasuredRows = {
  list: HTMLElement;
  rows: HTMLElement[];
  boxes: LayerRowBox[];
};

// The rows (`[rowAttribute]` inside `list`) and their boxes, relative to the
// list, or null when they don't match the `count` layers.
export function measureLayerRows(
  list: HTMLElement | null,
  rowAttribute: string,
  count: number,
  fromIndex: number,
): MeasuredRows | null {
  if (!list) {
    return null;
  }

  const rows = [...list.querySelectorAll<HTMLElement>(`[${rowAttribute}]`)];
  if (rows.length !== count || !rows[fromIndex]) {
    return null;
  }

  const listTop = list.getBoundingClientRect().top;
  const boxes = rows.map((row) => {
    const rect = row.getBoundingClientRect();
    return { top: rect.top - listTop, height: rect.height };
  });
  return { list, rows, boxes };
}

// A session lifting `lane`, row `index` of `measured`.
export function createSession(
  lane: LayerRef,
  index: number,
  measured: MeasuredRows,
  start: Pick<
    Session,
    "mode" | "pointerId" | "startOffsetY" | "startX" | "startY" | "active"
  >,
): Session {
  return {
    lane,
    fromIndex: index,
    targetIndex: index,
    rows: measured.rows,
    boxes: measured.boxes,
    lastY: start.startY,
    frame: 0,
    longPress: 0,
    ...start,
  };
}

// Lays the rows out for `session`: the lifted one at `offset` from where
// it started, the ones it has passed shifted out of its way.
export function paintLayerRows(
  session: Session,
  offset: number,
  indicator: HTMLDivElement | null,
) {
  const { rows, boxes, fromIndex, targetIndex } = session;
  rows.forEach((row, index) => {
    if (index === fromIndex) {
      row.style.transform = `translateY(${offset}px) scale(${LIFT_SCALE})`;
      return;
    }
    const shift = layerRowShift(boxes, index, fromIndex, targetIndex);
    row.style.transform = shift ? `translateY(${shift}px)` : "";
  });

  if (indicator) {
    indicator.hidden = targetIndex === fromIndex;
    indicator.style.transform = `translateY(${layerLandingTop(
      boxes,
      fromIndex,
      targetIndex,
    )}px)`;
  }
}

// Where a key moves a keyboard lift to, if it moves it.
export function keyboardTargetIndex(key: string, session: Session) {
  const count = session.rows.length;
  switch (key) {
    case "ArrowUp":
      return stepLayerIndex(session.targetIndex, -1, count);
    case "ArrowDown":
      return stepLayerIndex(session.targetIndex, 1, count);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
}
