import { useState } from "react";
import type { FxDeviceParameter } from "../../../fx-stack";
import { clamp } from "./color-wheel-values.ts";

// A typed value for one of the wheel's numbers, committed on Enter or blur
// and dropped on Escape.
export function ChannelField({
  parameter,
  onCommit,
}: {
  parameter: FxDeviceParameter;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) {
      return;
    }
    const value = Number.parseFloat(draft);
    setDraft(null);
    if (Number.isFinite(value)) {
      onCommit(clamp(value, parameter.min, parameter.max));
    }
  };
  const channel = parameter.wheel?.channel.toUpperCase() ?? "";
  return (
    <label className="fx-wheel__field">
      <span className={`fx-wheel__channel fx-wheel__channel--${channel}`}>
        {channel}
      </span>
      <input
        aria-label={parameter.label}
        data-fx-no-drag
        inputMode="decimal"
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit();
          } else if (event.key === "Escape") {
            setDraft(null);
          }
        }}
        type="text"
        value={draft ?? parameter.display}
      />
    </label>
  );
}
