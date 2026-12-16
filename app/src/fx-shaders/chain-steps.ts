// Turns a layer's effect chain steps into the prepared steps the chain draws.
import type { PreparedEffectStep } from "./chain-programs.ts";
import { type FrameAnalysisHub, INPUT_SAMPLE_PASS } from "./frame-analysis.ts";
import { canMergePass, isPerPixelPass, type MergedPrograms } from "./merge.ts";
import type { EffectChainStep } from "./registry.ts";
import type { EffectPass } from "./types.ts";

type CompilePass = (pass: EffectPass) => PreparedEffectStep["compiled"] | null;

// The effect id a panel wants the picture of at `step`, if any. Only a step
// that reads its picture back asks, since asking schedules a sample.
function wantedAnalysis(
  step: EffectChainStep,
  analysis: FrameAnalysisHub | null,
) {
  const id = step.effectId;
  const reads = step.pass.analyzes || step.pass.analyzesInput;
  return reads && id !== undefined && analysis?.wants(id) ? id : undefined;
}

// The steps `step` prepares into `prepared`.
function prepareStep(
  step: EffectChainStep,
  compile: CompilePass,
  analysis: FrameAnalysisHub | null,
  prepared: PreparedEffectStep[],
) {
  const wanted = wantedAnalysis(step, analysis);
  // A view-only pass changes nothing either, and costs nothing unless a
  // panel wants the picture at its position in this frame.
  if (step.pass.analyzes) {
    const compiled = wanted !== undefined ? compile(step.pass) : null;
    if (compiled && wanted !== undefined) {
      prepared.push({
        compiled,
        parameters: step.parameters,
        analysis: wanted,
      });
    }
    return;
  }
  // A pass that `analyzesInput` reads its input back in a step before it.
  if (step.pass.analyzesInput && wanted !== undefined) {
    const copy = compile(INPUT_SAMPLE_PASS);
    if (copy) {
      prepared.push({ compiled: copy, parameters: [], analysis: wanted });
    }
  }
  // A pass at its neutral settings changes nothing, so it costs nothing.
  if (step.pass.isIdentity?.(step.parameters)) {
    return;
  }
  const compiled = compile(step.pass);
  if (compiled) {
    prepared.push({ compiled, parameters: step.parameters });
  }
}

export function prepareSteps(
  steps: EffectChainStep[],
  compile: CompilePass,
  analysis: FrameAnalysisHub | null,
) {
  const prepared: PreparedEffectStep[] = [];
  for (const step of steps) {
    prepareStep(step, compile, analysis, prepared);
  }
  return prepared;
}

// The index past the run of steps starting at `start` that draw as one.
function runEnd(steps: PreparedEffectStep[], start: number) {
  let end = start + 1;
  // A view-only step is never merged (see `canMergePass`), so it reads
  // the picture between the passes around it.
  if (!canMergePass(steps[start].compiled.pass)) {
    return end;
  }
  while (end < steps.length && isPerPixelPass(steps[end].compiled.pass)) {
    end++;
  }
  return end;
}

// `steps` with each pass and the per-pixel passes straight after it
// drawn as one, where their merged program is ready.
export function mergeSteps(
  steps: PreparedEffectStep[],
  programs: MergedPrograms,
) {
  if (steps.length < 2) {
    return steps;
  }
  const merged: PreparedEffectStep[] = [];
  let start = 0;
  while (start < steps.length) {
    const end = runEnd(steps, start);
    const run = steps.slice(start, end);
    const compiled =
      run.length > 1
        ? programs.get(run.map((step) => step.compiled.pass))
        : null;
    if (compiled) {
      merged.push({
        compiled,
        parameters: run[0].parameters,
        partParameters: run.map((step) => step.parameters),
      });
    } else {
      merged.push(...run);
    }
    start = end;
  }
  return merged;
}
