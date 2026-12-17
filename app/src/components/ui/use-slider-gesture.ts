// The gesture state shared by the knob and the fader: the live value that
// drags, wheel turns, and keys move, and the commit that ends each gesture.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { quantize, type SliderNudge, sliderKeyTarget } from "./slider-value.ts";

const WHEEL_COMMIT_DELAY_MS = 300;

type DragState = { pointerId: number; lastY: number; raw: number };
type SliderPointerEvent = ReactPointerEvent<HTMLDivElement>;
/** How the slider moves one notch from `current`; `fine` for Shift. */
type SliderNotch = (current: number, fine: boolean) => SliderNudge;

type SliderGestureOptions = {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  /** The focusable slider element, which also takes wheel events. */
  targetRef: RefObject<HTMLDivElement | null>;
  nudge: SliderNotch;
};

// The live value and its pending commit: `emit` moves it, `flushCommit`
// reports the end of the gesture once.
function useSliderCommit({
  value,
  min,
  max,
  step,
  onChange,
  onCommit,
}: Omit<SliderGestureOptions, "disabled" | "targetRef" | "nudge">) {
  // The live value used by gestures, so rapid events do not wait for the
  // parent to re-render with the new `value` prop.
  const currentRef = useRef(value);
  const pendingCommitRef = useRef(false);
  const wheelTimerRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);

  if (!dragRef.current && !pendingCommitRef.current) {
    currentRef.current = value;
  }

  const propsRef = useRef({ onChange, onCommit });
  propsRef.current = { onChange, onCommit };

  const emit = useCallback(
    (next: number) => {
      const quantized = quantize(next, min, max, step);
      if (quantized === currentRef.current) {
        return;
      }
      currentRef.current = quantized;
      pendingCommitRef.current = true;
      propsRef.current.onChange(quantized);
    },
    [min, max, step],
  );

  const flushCommit = useCallback(() => {
    if (wheelTimerRef.current !== null) {
      window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
    }
    if (pendingCommitRef.current) {
      pendingCommitRef.current = false;
      propsRef.current.onCommit?.(currentRef.current);
    }
  }, []);

  const setAndCommit = useCallback(
    (next: number) => {
      flushCommit();
      emit(next);
      flushCommit();
    },
    [emit, flushCommit],
  );

  useEffect(
    () => () => {
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
      }
    },
    [],
  );

  return {
    currentRef,
    wheelTimerRef,
    dragRef,
    emit,
    flushCommit,
    setAndCommit,
  };
}

type SliderCommit = ReturnType<typeof useSliderCommit>;

// React registers wheel listeners as passive, so preventDefault needs a
// native listener to stop the surrounding panel from scrolling.
function useSliderWheel(
  targetRef: RefObject<HTMLDivElement | null>,
  disabled: boolean,
  nudge: SliderNotch,
  { currentRef, wheelTimerRef, emit, flushCommit }: SliderCommit,
) {
  const nudgeRef = useRef(nudge);
  nudgeRef.current = nudge;

  useEffect(() => {
    const target = targetRef.current;
    if (!target || disabled) {
      return;
    }
    const handleWheel = (event: WheelEvent) => {
      // Shift+wheel is reported as horizontal scrolling on some platforms.
      const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
      if (delta === 0) {
        return;
      }
      event.preventDefault();
      const move = nudgeRef.current(currentRef.current, event.shiftKey);
      emit(move(delta < 0 ? 1 : -1, false));
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
      }
      wheelTimerRef.current = window.setTimeout(
        flushCommit,
        WHEEL_COMMIT_DELAY_MS,
      );
    };
    target.addEventListener("wheel", handleWheel, { passive: false });
    return () => target.removeEventListener("wheel", handleWheel);
  }, [targetRef, disabled, currentRef, wheelTimerRef, emit, flushCommit]);
}

// The pointer drag: where it started, and moving and ending it.
function useSliderDrag(
  disabled: boolean,
  { dragRef, emit, flushCommit }: SliderCommit,
) {
  const [dragging, setDragging] = useState(false);

  // The drag of this pointer, if it is the one dragging.
  const dragOf = (event: SliderPointerEvent) => {
    const drag = dragRef.current;
    return drag?.pointerId === event.pointerId ? drag : null;
  };

  // Starts a drag from the position `raw` reads, and returns it, or null
  // for a press that does not drag.
  const startDrag = (
    event: SliderPointerEvent,
    raw: (event: SliderPointerEvent) => number,
  ) => {
    if (disabled || event.button !== 0) {
      return null;
    }
    event.preventDefault();
    flushCommit();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = raw(event);
    dragRef.current = {
      pointerId: event.pointerId,
      lastY: event.clientY,
      raw: start,
    };
    setDragging(true);
    return start;
  };

  // Moves the drag's raw position by the pointer's rise, then emits the
  // value at that position.
  const moveDrag = (
    event: SliderPointerEvent,
    nextRaw: (raw: number, rise: number) => number,
    valueAt: (raw: number) => number,
  ) => {
    const drag = dragOf(event);
    if (drag) {
      drag.raw = nextRaw(drag.raw, drag.lastY - event.clientY);
      drag.lastY = event.clientY;
      emit(valueAt(drag.raw));
    }
  };

  const endDrag = (event: SliderPointerEvent) => {
    if (!dragOf(event)) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
    flushCommit();
  };

  return { dragging, startDrag, moveDrag, endDrag };
}

export function useSliderGesture({
  disabled,
  targetRef,
  nudge,
  ...options
}: SliderGestureOptions) {
  const commit = useSliderCommit(options);
  useSliderWheel(targetRef, disabled, nudge, commit);
  const drag = useSliderDrag(disabled, commit);
  const { currentRef, emit } = commit;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = disabled
      ? null
      : sliderKeyTarget(
          event.key,
          nudge(currentRef.current, event.shiftKey),
          options.min,
          options.max,
        );
    if (next !== null) {
      event.preventDefault();
      emit(next);
    }
  };

  return { ...commit, ...drag, handleKeyDown };
}
