// How a knob's type-in editor shows and reads values.

// The value typed into the editor, in the readout's units: a minus sign or
// a trailing unit such as "%" is accepted.
export function parseKnobText(text: string, displayScale = 1) {
  const parsed = Number.parseFloat(text.trim().replace(/^\u2212/, "-"));
  return Number.isFinite(parsed) ? parsed / displayScale : undefined;
}

// The editor's starting text: the value in the readout's units.
export function knobEditText(value: number, displayScale = 1) {
  return String(Number((value * displayScale).toPrecision(12)));
}
