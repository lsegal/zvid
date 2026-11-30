import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  formatActivityAge,
  type MidiActivity,
  midiActivity,
} from "../../midi-input/activity.ts";
import { type MidiInputHub, midiInputHub } from "../../midi-input/input-hub.ts";
import "./midi-activity-light.css";

// A dot that fills while MIDI arrives and is an outline otherwise (#1693):
// from one device with `deviceId`, or from any input MIDI plays from without.
// It updates its own element from the activity store, once a frame at most,
// so a stream of messages never renders React.
export function MidiActivityLight({
  activity = midiActivity,
  deviceId,
  label,
  className,
  decorative = false,
}: {
  activity?: MidiActivity;
  deviceId?: string;
  label: string;
  className?: string;
  // Hidden from assistive tech where it would join a name, as in a list
  // option; its tooltip still shows on hover.
  decorative?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    let shownAt: number | undefined;
    const update = () => {
      element.dataset.active = String(activity.isLit(deviceId));
      const last = activity.last(deviceId);
      if (last?.at !== shownAt) {
        shownAt = last?.at;
        describe();
      }
    };
    // The age only changes the tooltip, so it's worked out when it's read.
    const describe = () => {
      const last = activity.last(deviceId);
      const text = last
        ? `${label}: ${deviceId === undefined ? `${last.device}, ` : ""}${last.summary}, ${formatActivityAge(performance.now() - last.at)}`
        : `${label}: nothing received yet`;
      element.title = text;
      element.setAttribute("aria-label", text);
    };
    update();
    describe();
    element.addEventListener("pointerenter", describe);
    element.addEventListener("focus", describe);
    const stop = activity.subscribe(update);
    return () => {
      stop();
      element.removeEventListener("pointerenter", describe);
      element.removeEventListener("focus", describe);
    };
  }, [activity, deviceId, label]);
  return (
    <span
      aria-hidden={decorative || undefined}
      aria-live="off"
      className={["midi-activity-light", className].filter(Boolean).join(" ")}
      data-active="false"
      data-midi-activity={deviceId ?? "all"}
      ref={ref}
      role={decorative ? undefined : "img"}
    />
  );
}

// The top bar's MIDI IN light, for every input MIDI plays from, while MIDI is
// on. zvid sends no MIDI, so there's no OUT light.
export function MidiInLight({ hub = midiInputHub }: { hub?: MidiInputHub }) {
  const { enabled } = useSyncExternalStore(hub.subscribe, hub.getState);
  return enabled ? (
    <span className="midi-in-light">
      <span aria-hidden="true">IN</span>
      <MidiActivityLight label="MIDI in" />
    </span>
  ) : null;
}
