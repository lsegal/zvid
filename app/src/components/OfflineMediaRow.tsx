// One offline media file's row in the Offline Media dialog.
import type { MediaItem } from "../media";
import type { MediaRelinkCandidate } from "../media-relink";
import type { OfflineMediaEntry, RelinkOutcome } from "../relink";
import {
  ForcedLinkConfirm,
  type PendingForcedLink,
} from "./OfflineMediaConfirm";
import { pluralize } from "./OfflineMediaReport";

export type ItemOutcome = Extract<RelinkOutcome, { item: MediaItem }>;

type BusyTone = "loading" | "linking";
type RowTone = "offline" | BusyTone | "linked" | "warning" | "failed";

function rowState(
  entry: OfflineMediaEntry,
  live: MediaItem | undefined,
  outcome: ItemOutcome | undefined,
  isRelinking: boolean,
): { tone: RowTone; label: string; detail?: string } {
  if (isRelinking) {
    return { tone: "linking", label: "Linking…" };
  }

  const availability = live?.availability ?? entry.item.availability;
  if (availability === "ready") {
    return outcome?.status === "linked" && outcome.warning
      ? {
          tone: "warning",
          label: "Linked with warning",
          detail: outcome.warning,
        }
      : { tone: "linked", label: "Linked ✓" };
  }
  if (availability === "hydrating") {
    return { tone: "loading", label: "Loading…" };
  }

  const reason =
    outcome?.status === "failed" ? outcome.reason : live?.lastError;
  return reason
    ? { tone: "failed", label: `Failed: ${reason}`, detail: reason }
    : { tone: "offline", label: "Offline" };
}

export function OfflineMediaRow({
  entry,
  live,
  outcome,
  isRelinking,
  pending,
  isBusy,
  onCancelLink,
  onLink,
  onLocate,
}: {
  entry: OfflineMediaEntry;
  live: MediaItem | undefined;
  outcome: ItemOutcome | undefined;
  isRelinking: boolean;
  pending: PendingForcedLink | null;
  isBusy: boolean;
  onCancelLink: () => void;
  onLink: (itemId: string, candidate: MediaRelinkCandidate) => void;
  onLocate: (entry: OfflineMediaEntry) => void;
}) {
  const state = rowState(entry, live, outcome, isRelinking);
  return (
    <li className="offline-media__row" key={entry.item.id}>
      <div className="offline-media__info">
        <strong className="offline-media__name">{entry.displayName}</strong>
        {entry.sourcePath ? (
          <small className="offline-media__path" title={entry.sourcePath}>
            {entry.sourcePath}
          </small>
        ) : null}
        <small className="offline-media__usage">
          {entry.clipCount
            ? `Used by ${pluralize(entry.clipCount, "clip")}`
            : "Not used by any clips"}
        </small>
        {state.tone === "warning" ? (
          <small className="offline-media__detail">{state.detail}</small>
        ) : null}
        {pending ? (
          <ForcedLinkConfirm
            isBusy={isBusy}
            item={entry.item}
            onCancel={onCancelLink}
            onLink={(link) => onLink(link.itemId, link.candidate)}
            pending={pending}
          />
        ) : null}
      </div>
      <span
        className={`offline-media__badge offline-media__badge--${state.tone}`}
        title={state.detail}
      >
        {state.tone === "linking" || state.tone === "loading" ? (
          <span aria-hidden="true" className="offline-media__spinner" />
        ) : null}
        {state.label}
      </span>
      <button
        className="ghost-button offline-media__locate"
        disabled={isBusy || state.tone === "linking"}
        onClick={() => onLocate(entry)}
        type="button"
      >
        Locate…
      </button>
    </li>
  );
}
