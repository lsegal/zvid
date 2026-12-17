// What a MIDI clip in the audio mix plays (see resolve.ts): its notes, as
// its timeline performs them, through its note generators and instrument,
// and the media id that performance plays as.
import { quartersToSeconds, secondsToQuarters } from "../app/timeline-math.ts";
import type { MidiNote } from "../midi-clip.ts";
import {
  type MidiClipTimeline,
  performMidiNotes,
} from "../midi-clip-timeline.ts";
import type { MidiChain } from "../midi-effects.ts";
import { applyNoteGenerators } from "../note-generators.ts";
import type { TrackContentSpan } from "../source-track-content.ts";
import type { AudioTimeSignature } from "./processor.ts";
import { type SynthClip, synthMediaId } from "./synth.ts";

// A MIDI clip with notes, and the timeline that loops them.
export type MidiSourceSpan = TrackContentSpan & {
  notes: readonly MidiNote[];
  midiTimeline?: MidiClipTimeline;
};

// The session's clock, for an instrument or generator with modulation.
export type MidiClipModulationClock = {
  offsetSeconds: number;
  signature: AudioTimeSignature;
};

// `span`'s clock when its instrument or a generator is modulated, else
// undefined: only what is modulated renders anew when its clip moves.
function modulationClockOf(
  span: MidiSourceSpan,
  chain: MidiChain,
  bpm: number,
  signature: AudioTimeSignature,
): MidiClipModulationClock | undefined {
  const modulated =
    (chain.instrument.kind !== "drums" && chain.instrument.modulation) ||
    chain.generators.some((generator) => generator.modulation);
  if (!modulated) {
    return undefined;
  }
  return {
    offsetSeconds: quartersToSeconds(span.startQ, bpm) - span.trimStartSeconds,
    signature,
  };
}

// What `span` plays through `chain` at `bpm`, and the media id it plays as.
export function midiClipSound(
  span: MidiSourceSpan,
  chain: MidiChain,
  bpm: number,
  signature: AudioTimeSignature,
) {
  const durationSeconds = span.trimStartSeconds + span.durationSeconds;
  const modulationClock = modulationClockOf(span, chain, bpm, signature);
  // The notes its timeline plays to its end, its loop repeated (see
  // midi-clip-timeline.ts). Generators step on the track's beat grid,
  // where the clip's quarter 0 falls trimmed-start quarters before the
  // clip.
  const notes = applyNoteGenerators(
    performMidiNotes(
      span.notes,
      span.midiTimeline,
      secondsToQuarters(durationSeconds, bpm),
    ),
    chain.generators,
    span.startQ - secondsToQuarters(span.trimStartSeconds, bpm),
    modulationClock && { ...modulationClock, bpm },
  );
  const synth: SynthClip = {
    notes,
    instrument: chain.instrument,
    durationSeconds,
    ...(modulationClock ? { modulationClock } : {}),
  };
  return { synth, mediaId: synthMediaId(span.id, synth, bpm) };
}
