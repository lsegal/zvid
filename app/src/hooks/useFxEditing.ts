import { useCallback, useState } from "react";
import { patchProjectState } from "../app/session-project.ts";
import type {
  ArrangementClip,
  Lane,
  ProjectState,
  SourceTrack,
} from "../app/types.ts";
import type { FxEditMode } from "../components/FxChain";
import { isShapeEffectName } from "../fx/effects/shape/shape.ts";
import type { EffectAnimation } from "../fx-animation-defaults";
import { isFxClip } from "../fx-clip.ts";
import type { EffectModulation } from "../fx-modulation-defaults";
import type { FxEffectScope } from "../fx-registry";
import {
  addEffect,
  copyEffect,
  duplicateEffect,
  effectHistoryLabels,
  type FxDevice,
  getEffectClipId,
  moveEffect,
  moveEffectToStack,
  placeEffect,
  removeEffect,
  removeEffects,
  resetEffect,
  type SessionEffect,
  setEffectAnimation,
  setEffectAnimationEnabled,
  setEffectEnabled,
  setEffectModulation,
  setEffectModulationEnabled,
  setEffectParameter,
  setLaneFxEnabled,
} from "../fx-stack";
import type { MidiNote } from "../midi-clip.ts";
import type { MidiClipTimeline } from "../midi-clip-timeline.ts";
import {
  setSourceSpanMidiTimeline,
  setSourceSpanNotes,
} from "../midi-editing.ts";
import { addInstrumentTrackGain } from "../midi-effects.ts";
import { addShapeTransform } from "../preview-edit.ts";
import type { ProjectHistoryAction } from "../project-history";
import {
  setTrackHidden,
  trackHiddenHistoryLabel,
} from "../track-visibility.ts";

export type FxEditingInputs = {
  dispatchProject: (action: ProjectHistoryAction<ProjectState>) => void;
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  lanes: Lane[];
  sourceTracks: SourceTrack[];
  timelineClipsRef: { current: ArrangementClip[] };
  // The current project, which Cut and Copy read the device's effect from.
  projectSnapshotRef: { current: ProjectState };
};

type TrackList = "lanes" | "sourceTracks";
type TrackSwitch = "fx" | "hidden";

const TRACK_FALLBACK_NAMES: Record<TrackList, string> = {
  lanes: "Layer",
  sourceTracks: "Source",
};

function trackSwitchLabel(kind: TrackSwitch, name: string, on: boolean) {
  return kind === "fx"
    ? effectHistoryLabels.layerFx(name, on)
    : trackHiddenHistoryLabel(name, on);
}

function setTrackSwitch<T extends Lane | SourceTrack>(
  tracks: T[],
  kind: TrackSwitch,
  trackId: string,
  on: boolean,
) {
  return kind === "fx"
    ? setLaneFxEnabled(tracks, trackId, on)
    : setTrackHidden(tracks, trackId, on);
}

function trackDisplayName(
  tracks: readonly { id: string; name: string }[],
  list: TrackList,
  trackId: string,
) {
  return (
    tracks.find((track) => track.id === trackId)?.name ??
    `${TRACK_FALLBACK_NAMES[list]} ${trackId}`
  );
}

function patchTrackSwitch(
  current: ProjectState,
  list: TrackList,
  { kind, trackId, on }: { kind: TrackSwitch; trackId: string; on: boolean },
) {
  return patchProjectState(
    current,
    list === "lanes"
      ? { lanes: setTrackSwitch(current.lanes, kind, trackId, on) }
      : {
          sourceTracks: setTrackSwitch(current.sourceTracks, kind, trackId, on),
        },
  );
}

// The FX chain's edits to layer and clip effect stacks.
export function useFxEditing({
  dispatchProject,
  commitProjectChange,
  lanes,
  sourceTracks,
  timelineClipsRef,
  projectSnapshotRef,
}: FxEditingInputs) {
  // The effect the FX panel last cut or copied, as it was then.
  const [fxClipboard, setFxClipboard] = useState<SessionEffect | null>(null);

  // Applies an effect-stack edit. Live gestures such as slider drags send
  // `transient` updates, and the `commit` that ends the gesture records the
  // whole gesture as one history entry.
  const editEffects = useCallback(
    (
      label: string,
      updater: (
        effects: SessionEffect[],
        project: ProjectState,
      ) => SessionEffect[],
      mode: "commit" | "transient" = "commit",
    ) => {
      const projectUpdater = (current: ProjectState) =>
        patchProjectState(current, {
          effects: updater(current.effects, current),
        });
      dispatchProject(
        mode === "transient"
          ? { type: "transient", updater: projectUpdater }
          : { type: "commit", label, updater: projectUpdater },
      );
    },
    [dispatchProject],
  );

  // A layer's or source track's FX or Hide switch. Neither is a source track
  // edit the lock refuses, so both work while the source tracks are locked.
  const commitTrackSwitch = useCallback(
    (list: TrackList, kind: TrackSwitch, trackId: string, on: boolean) => {
      const tracks = list === "lanes" ? lanes : sourceTracks;
      const name = trackDisplayName(tracks, list, trackId);
      commitProjectChange(trackSwitchLabel(kind, name, on), (current) =>
        patchTrackSwitch(current, list, { kind, trackId, on }),
      );
    },
    [commitProjectChange, lanes, sourceTracks],
  );

  const setLayerFxEnabled = useCallback(
    (laneId: string, enabled: boolean) =>
      commitTrackSwitch("lanes", "fx", laneId, enabled),
    [commitTrackSwitch],
  );

  const setSourceTrackFxEnabled = useCallback(
    (trackId: string, enabled: boolean) =>
      commitTrackSwitch("sourceTracks", "fx", trackId, enabled),
    [commitTrackSwitch],
  );

  const setLayerHidden = useCallback(
    (laneId: string, hidden: boolean) =>
      commitTrackSwitch("lanes", "hidden", laneId, hidden),
    [commitTrackSwitch],
  );

  const setSourceTrackHidden = useCallback(
    (trackId: string, hidden: boolean) =>
      commitTrackSwitch("sourceTracks", "hidden", trackId, hidden),
    [commitTrackSwitch],
  );

  // The piano roll's edits to a MIDI clip's notes: a note drag sends
  // `transient` updates and the `commit` labeled `label` ends it.
  const setMidiClipNotes = useCallback(
    (
      spanId: string,
      notes: readonly MidiNote[],
      label: string,
      mode: FxEditMode = "commit",
    ) => {
      const updater = (current: ProjectState) =>
        setSourceSpanNotes(current, spanId, notes);
      dispatchProject(
        mode === "transient"
          ? { type: "transient", updater }
          : { type: "commit", label, updater },
      );
    },
    [dispatchProject],
  );

  // Edits to a MIDI clip's Length, loop and Start marker, from its piano
  // roll's ruler and its Clip properties: a drag sends `transient` updates
  // and the `commit` labeled `label` ends it.
  const setMidiClipTimeline = useCallback(
    (
      spanId: string,
      timeline: MidiClipTimeline,
      label: string,
      mode: FxEditMode = "commit",
    ) => {
      const updater = (current: ProjectState) =>
        setSourceSpanMidiTimeline(current, spanId, timeline);
      dispatchProject(
        mode === "transient"
          ? { type: "transient", updater }
          : { type: "commit", label, updater },
      );
    },
    [dispatchProject],
  );

  const setFxDeviceEnabled = useCallback(
    (device: FxDevice, enabled: boolean) =>
      editEffects(
        effectHistoryLabels.enabled(device.effectName, enabled),
        (current) => setEffectEnabled(current, device.id, enabled),
      ),
    [editEffects],
  );

  const setFxDeviceParameter = useCallback(
    (
      device: FxDevice,
      key: string,
      value: number | string,
      mode: FxEditMode,
      label?: string,
    ) =>
      editEffects(
        label ?? effectHistoryLabels.parameter(device.effectName, key),
        (current) => setEffectParameter(current, device.id, key, value),
        mode,
      ),
    [editEffects],
  );

  const setFxDeviceAnimationEnabled = useCallback(
    (device: FxDevice, enabled: boolean) =>
      editEffects(
        effectHistoryLabels.animationEnabled(device.effectName, enabled),
        (current) => setEffectAnimationEnabled(current, device.id, enabled),
      ),
    [editEffects],
  );

  const setFxDeviceAnimation = useCallback(
    (device: FxDevice, animation: EffectAnimation, mode: FxEditMode) =>
      editEffects(
        effectHistoryLabels.animation(device.effectName),
        (current) => setEffectAnimation(current, device.id, animation),
        mode,
      ),
    [editEffects],
  );

  const moveFxDevice = useCallback(
    (device: FxDevice, toIndex: number) =>
      editEffects(effectHistoryLabels.move(device.effectName), (current) =>
        moveEffect(current, device.id, toIndex),
      ),
    [editEffects],
  );

  // Moves a device onto another stack, ahead of `beforeId` or else at its
  // end, as one undoable edit.
  const moveFxDeviceToStack = useCallback(
    (
      device: FxDevice,
      trackId: string,
      scope: FxEffectScope,
      beforeId: string | undefined,
    ) =>
      editEffects(effectHistoryLabels.move(device.effectName), (current) =>
        addInstrumentTrackGain(
          moveEffectToStack(current, device.id, trackId, beforeId, scope),
          trackId,
          `${device.id}:gain`,
        ),
      ),
    [editEffects],
  );

  const addFxDevice = useCallback(
    (trackId: string, effectName: string, id: string) => {
      // An FX clip's own stack takes the effects that work on a composite,
      // Order among them.
      const clipId = getEffectClipId(trackId);
      const scope =
        clipId !== undefined &&
        isFxClip(timelineClipsRef.current.find((clip) => clip.id === clipId))
          ? "fxClip"
          : undefined;
      // Made once, so the updater adds the same Transform however often
      // it runs.
      const transformId = crypto.randomUUID();
      editEffects(effectHistoryLabels.add(effectName), (current, project) => {
        const added = addEffect(
          current,
          trackId,
          effectName,
          undefined,
          id,
          scope,
        );
        // A Shape on a layer without a Transform starts as a centered
        // square rather than stretched over the whole canvas.
        return added !== current && isShapeEffectName(effectName)
          ? addShapeTransform(
              added,
              trackId,
              { width: project.canvasWidth, height: project.canvasHeight },
              transformId,
            )
          : addInstrumentTrackGain(added, trackId, `${id}:gain`);
      });
    },
    [editEffects, timelineClipsRef],
  );

  const removeFxDevice = useCallback(
    (device: FxDevice) =>
      editEffects(effectHistoryLabels.remove(device.effectName), (current) =>
        removeEffect(current, device.id),
      ),
    [editEffects],
  );

  const resetFxDevice = useCallback(
    (device: FxDevice) =>
      editEffects(effectHistoryLabels.reset(device.effectName), (current) =>
        resetEffect(current, device.id),
      ),
    [editEffects],
  );

  const duplicateFxDevice = useCallback(
    (device: FxDevice, id: string) =>
      editEffects(effectHistoryLabels.duplicate(device.effectName), (current) =>
        duplicateEffect(current, device.id, id),
      ),
    [editEffects],
  );

  const findEffect = useCallback(
    (device: FxDevice) =>
      projectSnapshotRef.current.effects.find(
        (effect) => effect.id === device.id,
      ),
    [projectSnapshotRef],
  );

  const copyFxDevice = useCallback(
    (device: FxDevice) => {
      const effect = findEffect(device);
      if (effect) {
        setFxClipboard(effect);
      }
    },
    [findEffect],
  );

  const cutFxDevice = useCallback(
    (device: FxDevice) => {
      const effect = findEffect(device);
      if (!effect) {
        return;
      }

      setFxClipboard(effect);
      editEffects(effectHistoryLabels.cut(device.effectName), (current) =>
        removeEffect(current, device.id),
      );
    },
    [editEffects, findEffect],
  );

  // Adds a copy of the cut or copied effect, under the new `id`, to the end
  // of the `trackId` stack.
  const pasteFxDevice = useCallback(
    (trackId: string, scope: FxEffectScope, id: string) => {
      if (!fxClipboard) {
        return;
      }

      const copy = copyEffect(fxClipboard, trackId, id);
      editEffects(effectHistoryLabels.paste(copy.effectName), (current) =>
        addInstrumentTrackGain(
          placeEffect(current, copy, scope),
          trackId,
          `${id}:gain`,
        ),
      );
    },
    [editEffects, fxClipboard],
  );

  const clearFxDevices = useCallback(
    (devices: readonly FxDevice[]) =>
      editEffects(effectHistoryLabels.clearAll(), (current) =>
        removeEffects(
          current,
          devices.map((device) => device.id),
        ),
      ),
    [editEffects],
  );

  const setFxDeviceModulationEnabled = useCallback(
    (device: FxDevice, enabled: boolean) =>
      editEffects(
        effectHistoryLabels.modulationEnabled(device.effectName, enabled),
        (current) => setEffectModulationEnabled(current, device.id, enabled),
      ),
    [editEffects],
  );

  const setFxDeviceModulation = useCallback(
    (device: FxDevice, modulation: EffectModulation, mode: FxEditMode) =>
      editEffects(
        effectHistoryLabels.modulation(device.effectName),
        (current) => setEffectModulation(current, device.id, modulation),
        mode,
      ),
    [editEffects],
  );

  return {
    editEffects,
    setLayerFxEnabled,
    setSourceTrackFxEnabled,
    setLayerHidden,
    setSourceTrackHidden,
    setMidiClipNotes,
    setMidiClipTimeline,
    setFxDeviceEnabled,
    setFxDeviceParameter,
    setFxDeviceAnimationEnabled,
    setFxDeviceAnimation,
    setFxDeviceModulationEnabled,
    setFxDeviceModulation,
    moveFxDevice,
    moveFxDeviceToStack,
    addFxDevice,
    removeFxDevice,
    resetFxDevice,
    duplicateFxDevice,
    fxClipboard,
    copyFxDevice,
    cutFxDevice,
    pasteFxDevice,
    clearFxDevices,
  };
}
