import { useEffect } from "react";
import {
  type SaveFailure,
  type SaveHealth,
  saveHealth,
  useSaveFailure,
} from "../save-health.ts";
import "./save-failure-banner.css";

export const SAVE_FAILURE_TITLE = "This session is not being saved.";

export const SAVE_FAILURE_CONSEQUENCE =
  "Your changes exist only in this tab and are lost if you reload or close it.";

export function describeSaveFailure(failure: SaveFailure) {
  return `Saving to this browser failed: ${failure.message}`;
}

// Stays up while the latest autosave or File › Save failed, until a save
// succeeds, and asks before the tab closes, so the user knows their work is
// unprotected before it is gone.
export function SaveFailureBanner({
  health = saveHealth,
  onExport,
}: {
  health?: SaveHealth;
  onExport: () => void;
}) {
  const failure = useSaveFailure(health);

  useEffect(() => {
    if (!failure) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [failure]);

  if (!failure) {
    return null;
  }
  return (
    <section className="save-failure-banner" role="alert">
      <div className="save-failure-banner__body">
        <strong>{SAVE_FAILURE_TITLE}</strong>
        <span>{SAVE_FAILURE_CONSEQUENCE}</span>
        <span className="save-failure-banner__error">
          {describeSaveFailure(failure)}
        </span>
      </div>
      <button
        className="ghost-button ghost-button--accent"
        onClick={failure.retry}
        type="button"
      >
        Try again
      </button>
      <button className="ghost-button" onClick={onExport} type="button">
        Export project
      </button>
    </section>
  );
}
