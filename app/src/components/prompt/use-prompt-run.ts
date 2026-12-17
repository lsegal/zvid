// Running a prompt from the prompt box (PromptPalette.tsx): the commands
// it has run, its reply or failure, and stopping it when the box closes.

import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type ChatGptClient,
  SIGNED_OUT_CODES,
  toChatGptError,
} from "../../prompt/chatgpt-client";
import {
  type PromptStep,
  type PromptSurface,
  runPrompt,
} from "../../prompt/prompt-agent";

export type RunState =
  | { kind: "idle" }
  | { kind: "running"; steps: PromptStep[] }
  | { kind: "done"; reply: string; steps: PromptStep[] }
  | { kind: "failed"; message: string; code?: string; steps: PromptStep[] };

type PromptRunOptions = {
  client: ChatGptClient;
  open: boolean;
  getSurface: () => PromptSurface | undefined;
  /** Runs as a prompt starts. */
  onStart: () => void;
  /** Runs once a prompt finishes, such as to clear the field. */
  onDone: () => void;
  /** Runs when a prompt failed because the sign-in is gone. */
  onSignedOut: () => void;
};

// Runs `text` on `surface`, reporting each command as it runs, unless
// `controller` stops it first.
async function runOn(
  text: string,
  surface: PromptSurface,
  controller: AbortController,
  { client, onDone, onSignedOut }: PromptRunOptions,
  setRun: Dispatch<SetStateAction<RunState>>,
) {
  const steps: PromptStep[] = [];
  try {
    const outcome = await runPrompt({
      prompt: text,
      surface,
      respond: (request) => client.respond(request),
      signal: controller.signal,
      onStep: (step) => {
        steps.push(step);
        if (!controller.signal.aborted) {
          setRun({ kind: "running", steps: [...steps] });
        }
      },
    });
    if (controller.signal.aborted) return;
    setRun({
      kind: "done",
      reply: outcome.reply || "Done.",
      steps: outcome.steps,
    });
    onDone();
  } catch (error) {
    if (controller.signal.aborted) return;
    const failure = toChatGptError(error);
    setRun({
      kind: "failed",
      message: failure.message,
      code: failure.code,
      steps: [...steps],
    });
    if (failure.code && SIGNED_OUT_CODES.has(failure.code)) onSignedOut();
  }
}

export function usePromptRun(options: PromptRunOptions) {
  const { open, getSurface, onStart } = options;
  const [run, setRun] = useState<RunState>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  // Closing stops a prompt in progress; its finished commands stay done.
  useEffect(() => {
    if (open) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setRun((state) => (state.kind === "running" ? { kind: "idle" } : state));
  }, [open]);

  async function start(text: string) {
    const surface = getSurface();
    if (!surface) {
      setRun({
        kind: "failed",
        message: "zvid isn't ready for commands yet. Try again in a moment.",
        steps: [],
      });
      return;
    }
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    onStart();
    setRun({ kind: "running", steps: [] });
    try {
      await runOn(text, surface, controller, options, setRun);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  return { run, setRun, start };
}
