import { SparklesIcon } from "@heroicons/react/24/solid";
import { type FormEvent, useRef, useState } from "react";
import type { ChatGptClient } from "../../prompt/chatgpt-client";
import type { PromptSurface } from "../../prompt/prompt-agent";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import "./prompt-palette.css";
import { PromptAccount } from "./PromptAccount";
import { PromptRunResult } from "./PromptRunResult";
import { useChatGptConnection } from "./use-chatgpt-connection.ts";
import { usePromptRun } from "./use-prompt-run.ts";

type PromptPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ChatGptClient;
  // The control surface the model's commands run on, when the app has one.
  getSurface: () => PromptSurface | undefined;
  // Where focus goes once the box closes.
  returnFocus?: () => void;
  // Opens the desktop app download, where Sign in with ChatGPT works.
  onDownloadDesktopApp: () => void;
};

function inputPlaceholder(ready: boolean, unavailable: boolean) {
  if (ready) {
    return "Tell zvid what to do, like “add a reverb to the selected clip”";
  }
  return unavailable
    ? "Get the desktop app to prompt zvid"
    : "Sign in with ChatGPT to prompt zvid";
}

// The prompt box: a Spotlight-style field that turns a request into zvid
// commands, run by the model on the user's ChatGPT plan.
export function PromptPalette({
  open,
  onOpenChange,
  client,
  getSurface,
  returnFocus,
  onDownloadDesktopApp,
}: PromptPaletteProps) {
  const [prompt, setPrompt] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const { run, setRun, start } = usePromptRun({
    client,
    open,
    getSurface,
    onStart: () => setNotice(null),
    onDone: () => setPrompt(""),
    onSignedOut: () => refresh(),
  });
  const {
    connection,
    status,
    notice,
    setNotice,
    signIn,
    cancelSignIn,
    signOut,
    refresh,
  } = useChatGptConnection(client, open, () => {
    setRun({ kind: "idle" });
    inputRef.current?.focus();
  });

  const ready = !!status?.signedIn && status.planUsage;
  // The web app can't sign in, so it points to the desktop app instead.
  const unavailable = status?.available === false;
  const running = run.kind === "running";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (text && !running && ready) await start(text);
  }

  const manageUsage = (
    <button
      className="prompt-palette__link"
      onClick={() => void client.openUsage()}
      type="button"
    >
      Manage usage
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="prompt-palette"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocus) return;
          event.preventDefault();
          returnFocus();
        }}
        // Typing here must not reach the editor's shortcuts.
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
      >
        <DialogTitle className="prompt-palette__title">Prompt zvid</DialogTitle>
        <form className="prompt-palette__form" onSubmit={submit}>
          <SparklesIcon aria-hidden="true" className="prompt-palette__icon" />
          <input
            aria-label="Prompt"
            autoComplete="off"
            className="prompt-palette__input"
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={inputPlaceholder(ready, unavailable)}
            readOnly={running}
            ref={inputRef}
            spellCheck={false}
            value={prompt}
          />
        </form>

        <PromptRunResult run={run} manageUsage={manageUsage} />

        <div className="prompt-palette__account">
          <PromptAccount
            connection={connection}
            ready={ready}
            running={running}
            manageUsage={manageUsage}
            onSignIn={() => void signIn()}
            onCancelSignIn={() => void cancelSignIn()}
            onSignOut={() => void signOut()}
            onDownloadDesktopApp={onDownloadDesktopApp}
          />
        </div>
        {notice ? (
          <p className="prompt-palette__notice" role="alert">
            {notice}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
