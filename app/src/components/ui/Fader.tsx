import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useId,
  useRef,
} from "react";
import type { KeyMapButtonProps } from "../fx/key-map-context.ts";
import { automationAccent } from "./automation-accent.ts";
import "./fader.css";
import { clamp } from "./slider-value.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";
import { useValueEditor } from "./use-value-editor.ts";
import { ValueEditorInput } from "./ValueEditorInput";

export type FaderTick = { value: number; label: string };

export type FaderProps = {
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  accent: string;
  label: string;
  format?: (value: number) => string;
  /** Reads a typed value, such as "-inf" for the bottom of the range. */
  parse?: (text: string) => number | undefined;
  /** Scale marks beside the track, such as 0 dB. */
  ticks?: readonly FaderTick[];
  /** Fires continuously while the value changes. */
  onChange: (value: number) => void;
  /** Fires once when a drag, wheel, keyboard, reset, or typed edit ends. */
  onCommit?: (value: number) => void;
  disabled?: boolean;
  /**
   * Where Animation or Modulation has moved the value to, drawn beside the
   * set value and read out in its place; undefined while nothing moves it.
   */
  live?: number;
  /** What MIDI Map mode adds to the control to select it for mapping. */
  mapProps?: KeyMapButtonProps;
};

const TRACK_HEIGHT = 112;
const FINE_FACTOR = 10;

const defaultFormat = (value: number) => String(value);

const defaultParse = (text: string) => {
  const parsed = Number.parseFloat(text.replace("−", "-"));
  return Number.isFinite(parsed) ? parsed : undefined;
};

// Typing "Mute", "-inf" or "−∞" goes to the bottom of the range.
const BOTTOM_WORDS = /^\s*(mute|[-−]?\s*(inf|∞))\s*$/i;

// A vertical fader: drag the track or its thumb, scroll, or use the arrow
// keys; double-click resets it, and clicking the readout types a value.
export function Fader({
  value,
  min,
  max,
  defaultValue,
  step,
  accent,
  label,
  format = defaultFormat,
  parse = defaultParse,
  ticks = [],
  onChange,
  onCommit,
  disabled = false,
  live,
  mapProps,
}: FaderProps) {
  const labelId = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  const range = max - min;
  const coarseStep = Math.max(step ?? 0, range / 78);
  const fineStep = step ?? range / 780;
  const pageStep = range / 13;

  const gesture = useSliderGesture({
    value,
    min,
    max,
    step,
    disabled,
    onChange,
    onCommit,
    targetRef: trackRef,
    nudge: (from, fine) => (direction, page) => {
      const increment = fine ? fineStep : coarseStep;
      return from + direction * (page ? pageStep : increment);
    },
  });
  const { currentRef, dragging, emit, flushCommit, setAndCommit, endDrag } =
    gesture;
  const editor = useValueEditor({
    disabled,
    flushCommit,
    setAndCommit,
    focusRef: trackRef,
    text: () => format(currentRef.current).replace(/\s*dB$/i, ""),
    parse: (text) => (BOTTOM_WORDS.test(text) ? min : parse(text)),
  });

  // The value at a pointer's height on the track.
  const valueAt = (clientY: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) {
      return currentRef.current;
    }
    return min + clamp((rect.bottom - clientY) / rect.height, 0, 1) * range;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A press on the track jumps there; Shift keeps the value for a fine
    // drag from it.
    const raw = gesture.startDrag(event, () =>
      event.shiftKey ? currentRef.current : valueAt(event.clientY),
    );
    if (raw !== null) {
      emit(raw);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const height = trackRef.current?.getBoundingClientRect().height || 1;
    const pixels = event.shiftKey ? height * FINE_FACTOR : height;
    gesture.moveDrag(
      event,
      (raw, rise) => clamp(raw + (rise / pixels) * range, min, max),
      (raw) => raw,
    );
  };

  const position = (at: number) =>
    range > 0 ? (clamp(at, min, max) - min) / range : 0;
  const valueText = format(value);
  // Where automation has moved the fader: a band from the set value and a
  // second line. A drag reads out the value being set.
  const automated = live !== undefined;
  const readout = automated && !dragging ? format(live) : valueText;
  const livePosition = position(live ?? value);

  return (
    <div
      {...mapProps}
      className={[
        "fader",
        dragging ? "fader--dragging" : "",
        disabled ? "fader--disabled" : "",
        automated ? "fader--automated" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        {
          "--fader-accent": accent,
          "--fader-automation": automationAccent(accent),
          "--fader-height": `var(--fx-fader-height, ${TRACK_HEIGHT}px)`,
          "--fader-position": position(value),
          "--fader-live": livePosition,
          "--fader-live-low": Math.min(livePosition, position(value)),
          "--fader-live-high": Math.max(livePosition, position(value)),
        } as CSSProperties
      }
    >
      <span className="fader__label" id={labelId} title={label}>
        {label}
      </span>
      <div className="fader__body">
        <div
          ref={trackRef}
          className="fader__track"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-labelledby={labelId}
          aria-orientation="vertical"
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
          <span className="fader__fill" aria-hidden="true" />
          {ticks.map((tick) => (
            <span
              aria-hidden="true"
              className="fader__mark"
              key={tick.label}
              style={
                { "--tick-position": position(tick.value) } as CSSProperties
              }
            />
          ))}
          {automated ? (
            <>
              <span className="fader__live-band" aria-hidden="true" />
              <span className="fader__live-line" aria-hidden="true" />
            </>
          ) : null}
          <span className="fader__thumb" aria-hidden="true" />
        </div>
        <span className="fader__scale" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              className="fader__tick"
              key={tick.label}
              style={
                { "--tick-position": position(tick.value) } as CSSProperties
              }
            >
              {tick.label}
            </span>
          ))}
        </span>
      </div>
      {editor.editing ? (
        <ValueEditorInput
          className="fader__input"
          label={`${label} value`}
          onChange={editor.setDraft}
          onClose={editor.closeEditor}
          value={editor.draft}
        />
      ) : (
        <button
          type="button"
          className="fader__value-text"
          disabled={disabled}
          title="Click to type a value"
          aria-label={`${label}: ${valueText}. Edit value`}
          onClick={editor.openEditor}
        >
          {readout}
        </button>
      )}
    </div>
  );
}
