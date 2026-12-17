import { ArrowPathIcon } from "@heroicons/react/24/solid";
import type { FxDeviceParameter } from "../../../fx-stack";
import type { FxParameterControlProps } from "../types";
import { ChannelField } from "./ColorWheelChannelField";
import { ColorWheelDisc } from "./ColorWheelDisc";
import { ColorWheelJog } from "./ColorWheelJog";
import { clamp, defaultOf, round } from "./color-wheel-values.ts";
import "./color-wheel-control.css";

// One of Levels' color wheels: a puck that tints the wheel's tonal range by
// moving its red, green and blue numbers apart, each of its Y, R, G and B
// numbers to type, a jog for the master Y, and a reset. A drag is one undo
// step however many numbers it moves.
export function ColorWheelControl({
  device,
  parameter,
  onSetParameter,
}: FxParameterControlProps) {
  const channels = parameter.channels ?? [parameter];
  const [master, red, green, blue] = channels;
  const reach = parameter.wheel?.reach ?? 1;
  const name = parameter.wheel?.name ?? parameter.label;

  // Sets several of the wheel's numbers as one edit: every one but the last
  // as a transient update, so the last one's commit records them together.
  const setValues = (
    values: ReadonlyArray<readonly [FxDeviceParameter, number]>,
    mode: "commit" | "transient",
  ) => {
    for (const [index, [channel, value]] of values.entries()) {
      onSetParameter(
        device,
        channel.key,
        round(clamp(value, channel.min, channel.max)),
        index === values.length - 1 ? mode : "transient",
      );
    }
  };

  const reset = () =>
    setValues(
      channels.map((channel) => [channel, defaultOf(channel)] as const),
      "commit",
    );

  return (
    <fieldset className="fx-wheel" data-fx-wheel={name} data-fx-no-drag>
      <legend className="fx-wheel__header">
        <span className="fx-wheel__label">{name}</span>
        <button
          aria-label={`Reset ${name}`}
          className="fx-wheel__reset"
          onClick={reset}
          title={`Reset ${name}`}
          type="button"
        >
          <ArrowPathIcon aria-hidden="true" />
        </button>
      </legend>
      <ColorWheelDisc
        blue={blue}
        green={green}
        name={name}
        reach={reach}
        red={red}
        setValues={setValues}
      />
      <div className="fx-wheel__fields">
        {channels.map((channel) => (
          <ChannelField
            key={channel.key}
            onCommit={(value) => setValues([[channel, value]], "commit")}
            parameter={channel}
          />
        ))}
      </div>
      <ColorWheelJog master={master} name={name} setValues={setValues} />
    </fieldset>
  );
}
