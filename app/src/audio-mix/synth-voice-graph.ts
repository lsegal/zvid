// A Synth voice's audio graph in an OfflineAudioContext: an oscillator
// through a lowpass filter into a gain shaped by the voice's envelope, with
// its expression and modulation scheduled on them.
import type { SynthParams } from "../midi-clip.ts";
import { scheduleVoiceCurve } from "./note-expression.ts";
import type { SynthVoice } from "./synth.ts";

// Schedules `voice` through `params` into `context`'s destination.
export function playSynthVoice(
  context: OfflineAudioContext,
  params: SynthParams,
  voice: SynthVoice,
) {
  const oscillator = context.createOscillator();
  oscillator.type = params.wave;
  oscillator.frequency.value = voice.frequency;
  oscillator.detune.value = params.detune;
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = params.cutoff;
  filter.Q.value = params.resonance;
  const gain = context.createGain();
  gain.gain.value = 0;
  const [first, ...rest] = voice.envelope;
  gain.gain.setValueAtTime(first.level, first.seconds);
  for (const point of rest) {
    gain.gain.linearRampToValueAtTime(point.level, point.seconds);
  }
  if (voice.detune) {
    scheduleVoiceCurve(oscillator.detune, voice.detune);
  }
  if (voice.cutoff) {
    scheduleVoiceCurve(filter.frequency, voice.cutoff);
  }
  if (voice.resonance) {
    scheduleVoiceCurve(filter.Q, voice.resonance);
  }
  const shaped = oscillator.connect(filter).connect(gain);
  if (voice.level) {
    const pressure = context.createGain();
    scheduleVoiceCurve(pressure.gain, voice.level);
    shaped.connect(pressure).connect(context.destination);
  } else {
    shaped.connect(context.destination);
  }
  oscillator.start(voice.startSeconds);
  oscillator.stop(voice.stopSeconds);
}
