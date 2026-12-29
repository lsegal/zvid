import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from "react";
import { LABEL_WIDTH_KEYBOARD_STEP } from "../app/constants.ts";
import {
  clampLabelWidth,
  DESKTOP_LABEL_WIDTH,
  type LabelWidthLimits,
  readLabelWidth,
} from "../app/layout-prefs.ts";

// Chromium's touch adjustment moves a touch near the rail onto it, since the
// rail is focusable, though the finger is past it. On a phone, the rail ends
// just short of beat 0, so that took a beat-0 range's start handle and double
// taps on the lane's first beat (#2357). A press past the rail goes to what's
// under the finger instead, as `forwarded`, and this returns true.
function forwardPastRail(
  event: ReactMouseEvent<HTMLHRElement>,
  forwarded: MouseEvent,
) {
  const rail = event.currentTarget;
  if (event.clientX <= rail.getBoundingClientRect().right) {
    return false;
  }
  document
    .elementsFromPoint(event.clientX, event.clientY)
    .find((element) => element !== rail)
    ?.dispatchEvent(forwarded);
  return true;
}

function mouseInit(event: ReactMouseEvent): MouseEventInit {
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    button: event.button,
    buttons: event.buttons,
    detail: event.detail,
  };
}

// The width of the timeline's track labels, which the rail between the
// labels and the lanes resizes by dragging or from the keyboard, within
// `limits` (the phone's labels have their own).
export function useLabelResize(limits: LabelWidthLimits = DESKTOP_LABEL_WIDTH) {
  const [labelWidth, setLabelWidth] = useState(() => readLabelWidth(limits));
  const labelResizeRef = useRef<{
    pointerId: number;
    pointerStartX: number;
    originWidth: number;
  } | null>(null);

  function commitLabelWidth(width: number) {
    const nextWidth = clampLabelWidth(width, limits);
    setLabelWidth(nextWidth);
    try {
      window.localStorage.setItem(limits.storageKey, String(nextWidth));
    } catch {
      // Storage can be unavailable (private mode, quota); resizing still works.
    }
  }

  function handleLabelResizePointerDown(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    if (event.button !== 0) {
      return;
    }
    if (
      forwardPastRail(
        event,
        new PointerEvent("pointerdown", {
          ...mouseInit(event),
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          isPrimary: event.isPrimary,
          width: event.width,
          height: event.height,
          pressure: event.pressure,
        }),
      )
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    labelResizeRef.current = {
      pointerId: event.pointerId,
      pointerStartX: event.clientX,
      originWidth: labelWidth,
    };
  }

  function handleLabelResizePointerMove(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    const resize = labelResizeRef.current;
    if (resize?.pointerId !== event.pointerId) {
      return;
    }

    setLabelWidth(
      clampLabelWidth(
        resize.originWidth + event.clientX - resize.pointerStartX,
        limits,
      ),
    );
  }

  function handleLabelResizePointerEnd(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    const resize = labelResizeRef.current;
    if (resize?.pointerId !== event.pointerId) {
      return;
    }

    labelResizeRef.current = null;
    commitLabelWidth(
      event.type === "pointercancel"
        ? labelWidth
        : resize.originWidth + event.clientX - resize.pointerStartX,
    );
  }

  function handleLabelResizeKeyDown(event: ReactKeyboardEvent<HTMLHRElement>) {
    let nextWidth: number;
    switch (event.key) {
      case "ArrowLeft":
        nextWidth = labelWidth - LABEL_WIDTH_KEYBOARD_STEP;
        break;
      case "ArrowRight":
        nextWidth = labelWidth + LABEL_WIDTH_KEYBOARD_STEP;
        break;
      case "Home":
        nextWidth = limits.min;
        break;
      case "End":
        nextWidth = limits.max;
        break;
      default:
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    commitLabelWidth(nextWidth);
  }

  // A double click resets the width, unless it was meant for the lane
  // (see forwardPastRail).
  function handleLabelResizeDoubleClick(event: ReactMouseEvent<HTMLHRElement>) {
    if (!forwardPastRail(event, new MouseEvent("dblclick", mouseInit(event)))) {
      commitLabelWidth(limits.default);
    }
  }

  return {
    labelWidth,
    limits,
    commitLabelWidth,
    handleLabelResizePointerDown,
    handleLabelResizePointerMove,
    handleLabelResizePointerEnd,
    handleLabelResizeKeyDown,
    handleLabelResizeDoubleClick,
  };
}
