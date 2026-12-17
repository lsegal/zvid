// The prompt box's ChatGPT account row (PromptPalette.tsx): checking the
// sign-in, signing in or out, or getting the desktop app where it works.

import type { ReactNode } from "react";
import type { Connection } from "./use-chatgpt-connection.ts";

type PromptAccountProps = {
  connection: Connection;
  /** Signed in with plan usage allowed. */
  ready: boolean;
  running: boolean;
  /** The Manage usage link. */
  manageUsage: ReactNode;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onSignOut: () => void;
  onDownloadDesktopApp: () => void;
};

export function PromptAccount({
  connection,
  ready,
  running,
  manageUsage,
  onSignIn,
  onCancelSignIn,
  onSignOut,
  onDownloadDesktopApp,
}: PromptAccountProps) {
  if (connection.kind === "loading") {
    return <span>Checking your ChatGPT sign-in…</span>;
  }
  if (connection.kind === "signing-in") {
    return (
      <>
        <span>Finish signing in in your browser…</span>
        <button
          className="prompt-palette__link"
          onClick={onCancelSignIn}
          type="button"
        >
          Cancel
        </button>
      </>
    );
  }
  const { status } = connection;
  if (!status.available) {
    return (
      <>
        <span>Prompts run on your ChatGPT plan in the zvid desktop app.</span>
        <button
          className="prompt-palette__download"
          onClick={onDownloadDesktopApp}
          type="button"
        >
          Download the desktop app
        </button>
      </>
    );
  }
  if (ready) {
    // The signed-in account, after the plan name.
    const accountSuffix = status.email ? ` · ${status.email}` : "";
    return (
      <>
        <span>
          Using ChatGPT plan
          {accountSuffix}
        </span>
        {manageUsage}
        <button
          className="prompt-palette__link"
          disabled={running}
          onClick={onSignOut}
          type="button"
        >
          Sign out
        </button>
      </>
    );
  }
  return (
    <>
      <span>
        {status.signedIn
          ? "Allow zvid to use your ChatGPT plan to run prompts."
          : "Prompts run on your ChatGPT plan. No API key needed."}
      </span>
      <button
        className="prompt-palette__chatgpt"
        onClick={onSignIn}
        type="button"
      >
        Continue with ChatGPT
      </button>
    </>
  );
}
