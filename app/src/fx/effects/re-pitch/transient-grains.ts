// The grains Re-Pitch's Transients algorithm overlap-adds: each reads the
// recent input at the pitch ratio under a window, and a transient grain
// rises in a millisecond and holds for half a grain before it falls.

export type Grain = {
  active: boolean;
  transient: boolean;
  // The input frame it reads next, fractional, and how far it moves a frame.
  position: number;
  rate: number;
  age: number;
  // Frames left of its fade out, of fadeLength; 0 while it is not fading.
  fade: number;
  fadeLength: number;
};

export function createGrain(): Grain {
  return {
    active: false,
    transient: false,
    position: 0,
    rate: 1,
    age: 0,
    fade: 0,
    fadeLength: 0,
  };
}

// A free grain, or when all are busy the one nearest its end.
export function claimGrain(grains: readonly Grain[]) {
  let grain = grains[0];
  for (const candidate of grains) {
    if (!candidate.active) {
      return candidate;
    }
    if (candidate.age > grain.age) {
      grain = candidate;
    }
  }
  return grain;
}

// Starts fading `grain` out over `length` frames, unless it already is.
export function fadeGrain(grain: Grain, length: number) {
  if (!grain.fade) {
    grain.fade = length;
    grain.fadeLength = length;
  }
}

// The grain's gain at its age: a Hann window over `grainLength` frames, or
// for a transient grain a rise over `attackFrames` and a hold to the
// window's middle, times its fade out.
export function grainEnvelope(
  grain: Grain,
  grainLength: number,
  attackFrames: number,
) {
  const { age } = grain;
  let gain: number;
  if (grain.transient && age < attackFrames) {
    gain = Math.sin((Math.PI / 2) * (age / attackFrames)) ** 2;
  } else if (grain.transient && age < grainLength / 2) {
    gain = 1;
  } else {
    gain = Math.sin((Math.PI * age) / grainLength) ** 2;
  }
  if (grain.fadeLength) {
    gain *= grain.fade / grain.fadeLength;
  }
  return gain;
}
