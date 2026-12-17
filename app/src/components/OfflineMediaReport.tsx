// The Offline Media dialog's summary of a Locate Files or Locate Folder run.
import {
  mediaDisplayName,
  type RelinkOutcome,
  type RelinkReport,
} from "../relink";
import { fileBasename } from "./OfflineMediaConfirm";

export function pluralize(
  count: number,
  singular: string,
  plural = `${singular}s`,
) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function OfflineMediaReport({
  report,
  unresolved,
  expanded,
  onToggle,
}: {
  report: RelinkReport;
  unresolved: RelinkOutcome[];
  expanded: boolean;
  onToggle: () => void;
}) {
  const count = (status: RelinkOutcome["status"]) =>
    report.outcomes.filter((outcome) => outcome.status === status).length;
  const linked = count("linked");
  const failed = count("failed");
  const unmatched = count("unmatched");
  const ambiguous = count("ambiguous");

  const parts = report.outcomes.length
    ? [
        `Linked ${linked}`,
        failed ? `${failed} failed` : "",
        unmatched
          ? `${pluralize(unmatched, "file")} didn't match any offline media`
          : "",
        ambiguous
          ? `${pluralize(ambiguous, "file")} matched more than one offline file`
          : "",
      ].filter(Boolean)
    : ["No media files were found in the selection"];

  return (
    <div
      className={`offline-media__banner ${failed || unresolved.length ? "offline-media__banner--warning" : "offline-media__banner--success"}`}
      role="status"
    >
      <p>
        {parts.join(" · ")}
        {unresolved.length ? (
          <>
            {" "}
            <button
              aria-expanded={expanded}
              className="offline-media__toggle"
              onClick={onToggle}
              type="button"
            >
              {expanded ? "(hide)" : "(show)"}
            </button>
          </>
        ) : null}
      </p>
      {expanded ? (
        <ul className="offline-media__unresolved">
          {unresolved.map((outcome) => (
            <li key={outcome.file}>
              <code title={outcome.file}>{fileBasename(outcome.file)}</code>
              {outcome.status === "ambiguous"
                ? ` could be ${outcome.items.map((item) => item.sourcePath ?? mediaDisplayName(item)).join(" or ")}. Use Locate… on the right row.`
                : " didn't match any offline media."}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
