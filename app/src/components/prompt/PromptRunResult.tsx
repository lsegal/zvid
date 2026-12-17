// What a prompt run shows in the prompt box (PromptPalette.tsx): its
// progress, reply or failure, and the commands it ran.

import {
  CheckCircleIcon,
  ExclamationCircleIcon,
} from "@heroicons/react/24/solid";
import type { ReactNode } from "react";
import { USAGE_LIMIT_CODE } from "../../prompt/chatgpt-client";
import type { PromptStep } from "../../prompt/prompt-agent";
import { positionKey } from "../position-key.ts";
import type { RunState } from "./use-prompt-run.ts";

function StepList({ steps }: { steps: PromptStep[] }) {
  if (!steps.length) return null;
  return (
    <ol className="prompt-palette__steps" aria-label="Commands run">
      {steps.map((step, index) => (
        <li
          // Steps only append, so their order is stable.
          key={positionKey(index)}
          className={step.ok ? undefined : "prompt-palette__step--failed"}
          title={step.message}
        >
          {step.ok ? (
            <CheckCircleIcon aria-hidden="true" />
          ) : (
            <ExclamationCircleIcon aria-hidden="true" />
          )}
          {step.command}
        </li>
      ))}
    </ol>
  );
}

function runMessage(run: Exclude<RunState, { kind: "idle" }>) {
  switch (run.kind) {
    case "running":
      return "Working…";
    case "done":
      return run.reply;
    default:
      return run.message;
  }
}

export function PromptRunResult({
  run,
  manageUsage,
}: {
  run: RunState;
  /** The Manage usage link, shown once the plan's usage runs out. */
  manageUsage: ReactNode;
}) {
  if (run.kind === "idle") {
    return null;
  }
  const usageLimit = run.kind === "failed" && run.code === USAGE_LIMIT_CODE;
  return (
    <div
      aria-live="polite"
      className={`prompt-palette__result prompt-palette__result--${run.kind}`}
      role="status"
    >
      <p>{runMessage(run)}</p>
      <StepList steps={run.steps} />
      {usageLimit ? manageUsage : null}
    </div>
  );
}
