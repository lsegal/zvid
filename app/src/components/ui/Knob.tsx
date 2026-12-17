import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useId,
  useRef,
} from "react";
import { taperPosition, taperValue } from "../../fx/taper.ts";
import type { FxNumberTaper } from "../../fx/types.ts";
import type { KeyMapButtonProps } from "../fx/key-map-context.ts";
import { automationAccent } from "./automation-accent.ts";
import { KnobFace } from "./KnobFace";
import "./knob.css";
import { knobEditText, parseKnobText } from "./knob-text.ts";
import { clamp, type SliderNudge } from "./slider-value.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";
import { useValueEditor } from "./use-value-editor.ts";
import { ValueEditorInput } from "./ValueEditorInput";

export type KnobProps = {
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  /** Draw the value arc from the center of the range (e.g. hue shift). */
  bipolar?: boolean;
  /** How the travel maps to the range; a log taper moves by ratio. */
  taper?: FxNumberTaper;
  accent: string;
  label: string;
  format?: (value: number) => string;
  /**
   * What the readout multiplies the value by, such as 100 for a 0–1 value
   * read out as a percentage, so the type-in editor shows and parses the
   * readout's units.
   */
  displayScale?: number;
  /** Fires continuously while the value changes. */
  onChange: (value: number) => void;
  /** Fires once when a drag, wheel, keyboard, reset, or typed edit ends. */
  onCommit?: (value: number) => void;
  disabled?: boolean;
  className?: string;
  /**
   * Where Animation or Modulation has moved the value to, drawn beside the
   * set value and read out in its place; undefined while nothing moves it.
   */
  live?: number;
  /** What MIDI Map mode adds to the control to select it for mapping. */
  mapProps?: KeyMapButtonProps;
};

const DRAG_PIXELS = 200;
const FINE_FACTOR = 10;

function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

const defaultFormat = (value: number) => String(value);

export function Knob({
  value,
  min,
  max,
  defaultValue,
  step,
  bipolar = false,
  taper = "linear",
  accent,
  label,
  format = defaultFormat,
  displayScale = 1,
  onChange,
  onCommit,
  disabled = false,
  className,
  live,
  mapProps,
}: KnobProps) {
  const labelId = useId();
  const dialRef = useRef<HTMLDivElement>(null);
  const range = max - min;
  const coarseStep = step ?? range / 100;
  const fineStep = step ?? range / 1000;
  const pageStep = step
    ? Math.max(step, Math.round(range / 10 / step) * step)
    : range / 10;
  const positionOf = (next: number) => taperPosition(next, min, max, taper);
  // `from` moved by `increment`, or with a log taper by `fraction` of the
  // travel, at least a whole step.
  const nudge = (from: number, increment: number, fraction: number) => {
    if (taper !== "log") {
      return from + increment;
    }
    const next = taperValue(positionOf(from) + fraction, min, max, taper);
    return step && Math.abs(next - from) < step
      ? from + Math.sign(fraction) * step
      : next;
  };
  const notch =
    (from: number, fine: boolean): SliderNudge =>
    (direction, page) => {
      if (page) {
        return nudge(from, direction * pageStep, direction / 10);
      }
      const increment = fine ? fineStep : coarseStep;
      const fraction = fine ? 1 / 1000 : 1 / 100;
      return nudge(from, direction * increment, direction * fraction);
    };

  const gesture = useSliderGesture({
    value,
    min,
    max,
    step,
    disabled,
    onChange,
    onCommit,
    targetRef: dialRef,
    nudge: notch,
  });
  const { currentRef, dragging, flushCommit, setAndCommit, endDrag } = gesture;
  const editor = useValueEditor({
    disabled,
    flushCommit,
    setAndCommit,
    focusRef: dialRef,
    text: () => knobEditText(currentRef.current, displayScale),
    parse: (text) => parseKnobText(text, displayScale),
  });

  // Drags move along the travel, so a log taper drags by ratio.
  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    gesture.startDrag(event, () => positionOf(currentRef.current));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pixels = event.shiftKey ? DRAG_PIXELS * FINE_FACTOR : DRAG_PIXELS;
    gesture.moveDrag(
      event,
      (raw, rise) => clamp(raw + rise / pixels, 0, 1),
      (raw) => taperValue(raw, min, max, taper),
    );
  };

  const valueText = format(value);
  // A drag reads out the value being set rather than the automated one.
  const automated = live !== undefined;
  const readout = automated && !dragging ? format(live) : valueText;

  return (
    <div
      {...mapProps}
      className={cn(
        "knob",
        dragging && "knob--dragging",
        disabled && "knob--disabled",
        automated && "knob--automated",
        className,
      )}
      style={
        {
          "--knob-accent": accent,
          "--knob-automation": automationAccent(accent),
        } as CSSProperties
      }
    >
      <span className="knob__label" id={labelId} title={label}>
        {label}
      </span>
      <div
        ref={dialRef}
        className="knob__dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-labelledby={labelId}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={gesture.handleKeyDown}
        onKeyUp={flushCommit}
        onBlur={flushCommit}
        onDoubleClick={() => {
          if (!disabled) {
            setAndCommit(defaultValue);
          }
        }}
      >
        <KnobFace
          position={positionOf(value)}
          livePosition={automated ? positionOf(live) : undefined}
          bipolar={bipolar}
        />
      </div>
      {editor.editing ? (
        <ValueEditorInput
          className="knob__input"
          label={`${label} value`}
          onChange={editor.setDraft}
          onClose={editor.closeEditor}
          value={editor.draft}
        />
      ) : (
        <button
          type="button"
          className="knob__value-text"
          disabled={disabled}
          title="Double-click or press Enter to type a value"
          aria-label={`${label}: ${valueText}. Edit value`}
          onDoubleClick={editor.openEditor}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              editor.openEditor();
            }
          }}
        >
          {readout}
        </button>
      )}
    </div>
  );
}
