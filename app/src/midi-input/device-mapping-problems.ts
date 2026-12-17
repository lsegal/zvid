// Validation of the MIDI device mappings in midi-devices.json: what's wrong
// with a mapping, control by control.
import {
  expandControls,
  MIDI_CONTROL_KINDS,
  MIDI_CONTROL_TYPES,
  MIDI_RELATIVE_FORMATS,
  type MidiControlEntry,
  type MidiDeviceMapping,
  normalizePortName,
} from "./device-mapping-schema.ts";

// What's wrong with the mapping's own fields, its controls aside.
function fieldProblems(mapping: MidiDeviceMapping): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(mapping.id ?? "")) {
    problems.push("id must be kebab-case");
  }
  if (!mapping.manufacturer || !mapping.model) {
    problems.push("needs a manufacturer and a model");
  }
  if (!mapping.portNames?.length) {
    problems.push("needs a port name");
  }
  for (const name of mapping.portNames ?? []) {
    if (name !== name.toLowerCase() || !normalizePortName(name).trim()) {
      problems.push(`port name "${name}" must be lowercase and non-empty`);
    }
  }
  if (!/^https:\/\/\S+$/.test(mapping.source?.url ?? "")) {
    problems.push("source needs an https url");
  }
  if (!mapping.source?.title) {
    problems.push("source needs a title");
  }
  if (!["documented", "inventory"].includes(mapping.source?.verification)) {
    problems.push("source verification must be documented or inventory");
  }
  return problems;
}

function numberProblems(entry: MidiControlEntry, count: number): string[] {
  const numbered = entry.type === "note" || entry.type === "cc";
  const number = entry.number as number;
  const inRange =
    Number.isInteger(number) && number >= 0 && number + count - 1 <= 127;
  return [
    ...(numbered === (entry.number !== undefined)
      ? []
      : ["only note and cc messages have a number"]),
    ...(numbered && !inRange ? ["number out of 0 to 127"] : []),
  ];
}

// What's wrong with one control entry, or run of them.
function entryProblems(entry: MidiControlEntry): string[] {
  const problems: string[] = [];
  const problem = (text: string) => problems.push(`${entry.name}: ${text}`);
  if (!entry.name) {
    problems.push("control without a name");
  }
  if (!MIDI_CONTROL_KINDS.includes(entry.kind)) {
    problem(`unknown kind ${entry.kind}`);
  }
  if (!MIDI_CONTROL_TYPES.includes(entry.type)) {
    problem(`unknown type ${entry.type}`);
  }
  if (
    !Number.isInteger(entry.channel) ||
    entry.channel < 1 ||
    entry.channel > 16
  ) {
    problem("channel must be 1 to 16");
  }
  const count = entry.count ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    problem("bad count");
  }
  if (count > 1 && !entry.name.includes("{n}")) {
    problem("a run needs {n} in its name");
  }
  if (entry.relative && entry.type !== "cc") {
    problem("only a cc control can be relative");
  }
  if (entry.relative && !MIDI_RELATIVE_FORMATS.includes(entry.relative)) {
    problem(`unknown relative format ${entry.relative}`);
  }
  for (const text of numberProblems(entry, count)) {
    problem(text);
  }
  return problems;
}

// Controls of `mapping` sending a note or CC another control already sends.
function duplicateProblems(mapping: MidiDeviceMapping): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const control of expandControls(mapping.controls)) {
    if (control.type === "note" || control.type === "cc") {
      const message = `${control.type}:${control.channel}:${control.number}`;
      if (seen.has(message)) {
        problems.push(`${control.name}: another control sends ${message}`);
      }
      seen.add(message);
    }
  }
  return problems;
}

/** What's wrong with `mapping`, for validating the data. */
export function mappingProblems(mapping: MidiDeviceMapping): string[] {
  const problems = fieldProblems(mapping);
  if (!mapping.controls?.length) {
    problems.push("needs controls");
  } else {
    problems.push(...mapping.controls.flatMap(entryProblems));
    problems.push(...duplicateProblems(mapping));
  }
  return problems.map((text) => `${mapping.id}: ${text}`);
}
