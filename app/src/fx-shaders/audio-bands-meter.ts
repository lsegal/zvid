// A pair of analysers, one per channel of a stereo signal.
export type StereoAnalysers = { left: AnalyserNode; right: AnalyserNode };

// The program mix's left and right channels, before the preview volume, for
// the transport bar's VU meter. A mono mix reads the same on both. When the
// mix ends in a limiter, `preLimiter` reads the same mix before it: the
// limiter never lets the mix past full scale, so only there can the clip
// light see it go over 0 dB.
export type MasterMeterTap = StereoAnalysers & {
  preLimiter?: StereoAnalysers;
};

// The meter reads only the samples that arrived since its last frame, so
// each analyser keeps enough for frames this far apart: well past a 30 fps
// frame, as each frame copies the whole analyser.
const METER_MAX_FRAME_GAP_SECONDS = 0.08;

// The smallest analyser size, a power of two, holding a frame gap's worth
// of samples at `sampleRate`: 4096 at 44.1 or 48 kHz.
export function meterFftSize(sampleRate: number) {
  const samples = sampleRate * METER_MAX_FRAME_GAP_SECONDS;
  return Math.min(32768, Math.max(32, 2 ** Math.ceil(Math.log2(samples))));
}

// Splits `context`'s input into one analyser per channel, upmixing mono to
// both sides first (a splitter alone would leave the right channel silent).
export function createMeterTap(context: BaseAudioContext) {
  const input = context.createGain();
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";
  const splitter = context.createChannelSplitter(2);
  input.connect(splitter);
  const fftSize = meterFftSize(context.sampleRate);
  const [left, right] = [0, 1].map((channel) => {
    const analyser = context.createAnalyser();
    analyser.fftSize = fftSize;
    analyser.smoothingTimeConstant = 0;
    splitter.connect(analyser, channel);
    return analyser;
  });
  return { input, tap: { left, right } as StereoAnalysers };
}
