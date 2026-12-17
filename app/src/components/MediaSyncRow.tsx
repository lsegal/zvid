// One media item's row in the Media Sync dialog: its sync state, transfer
// progress and the ways to recover it.
import type { MediaRelinkCandidate } from "../media-relink";
import {
  formatMegabytes,
  type MediaSyncEntry,
  type MediaSyncRole,
  type MediaSyncState,
  mediaSyncFraction,
} from "../media-sync";
import {
  ForcedLinkConfirm,
  type PendingForcedLink,
} from "./OfflineMediaConfirm";

export type MediaSyncPeer = { name: string; color: string };

const STATE_LABELS: Record<MediaSyncState, string> = {
  receiving: "Receiving",
  queued: "Queued",
  unavailable: "Unavailable",
  offline: "Offline",
  ready: "Ready",
};

const ROLE_LABELS: Record<MediaSyncRole, string> = {
  arrangement: "Arrangement",
  source: "Source track",
  unused: "Not used by any clips",
};

function kindIcon(entry: MediaSyncEntry) {
  return entry.item?.kind === "audio" ? "♪" : "▶";
}

function isTransferring(entry: MediaSyncEntry) {
  return entry.state === "receiving" || entry.state === "queued";
}

function progressText(entry: MediaSyncEntry, percent: number) {
  if (entry.state === "queued") {
    return "Waiting…";
  }
  return entry.total > 0
    ? `${percent}% · ${formatMegabytes(entry.received)} / ${formatMegabytes(entry.total)} MB`
    : "Starting…";
}

function MediaSyncUsage({
  entry,
  peer,
}: {
  entry: MediaSyncEntry;
  peer?: MediaSyncPeer;
}) {
  return (
    <small className="offline-media__usage">
      {ROLE_LABELS[entry.role]}
      {entry.source === "url" ? " · from Sample" : null}
      {peer && entry.source === "peer" && isTransferring(entry) ? (
        <>
          {" · from "}
          <span
            className="media-sync-dialog__peer"
            style={{ color: peer.color }}
          >
            {peer.name}
          </span>
        </>
      ) : null}
    </small>
  );
}

function MediaSyncProgress({ entry }: { entry: MediaSyncEntry }) {
  const percent = Math.floor(mediaSyncFraction(entry) * 100);
  return (
    <div className="media-sync-dialog__progress">
      <div
        aria-label={`${entry.displayName} progress`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="media-sync-dialog__bar"
        role="progressbar"
      >
        <span
          className="media-sync-dialog__bar-fill"
          style={{ width: `${percent}%` }}
        />
      </div>
      <small className="media-sync-dialog__bytes">
        {progressText(entry, percent)}
      </small>
    </div>
  );
}

type MediaSyncRowProps = {
  entry: MediaSyncEntry;
  peer?: MediaSyncPeer;
  isBusy: boolean;
  isRelinking: boolean;
  // The forced link awaiting confirmation for this row, if any.
  confirm: PendingForcedLink | null;
  onCancelConfirm: () => void;
  onLink: (itemId: string, candidate: MediaRelinkCandidate) => void;
  onRetry: () => void;
  onLocate: () => void;
};

export function MediaSyncRow({
  entry,
  peer,
  isBusy,
  isRelinking,
  confirm,
  onCancelConfirm,
  onLink,
  onRetry,
  onLocate,
}: MediaSyncRowProps) {
  const canRecover =
    Boolean(entry.item) &&
    (entry.state === "unavailable" || entry.state === "offline");
  return (
    <li
      className={`media-sync-dialog__row media-sync-dialog__row--${entry.state}`}
    >
      <span aria-hidden="true" className="media-sync-dialog__icon">
        {kindIcon(entry)}
      </span>
      <div className="offline-media__info">
        <strong className="offline-media__name" title={entry.displayName}>
          {entry.displayName}
        </strong>
        <MediaSyncUsage entry={entry} peer={peer} />
        {isTransferring(entry) ? <MediaSyncProgress entry={entry} /> : null}
        {confirm && entry.item ? (
          <ForcedLinkConfirm
            isBusy={isBusy}
            item={entry.item}
            onCancel={onCancelConfirm}
            onLink={(link) => onLink(link.itemId, link.candidate)}
            pending={confirm}
          />
        ) : null}
      </div>
      <span
        className={`media-sync-dialog__chip media-sync-dialog__chip--${entry.state}`}
        title={entry.item?.lastError}
      >
        {entry.state === "receiving" || isRelinking ? (
          <span aria-hidden="true" className="offline-media__spinner" />
        ) : null}
        {isRelinking ? "Linking…" : STATE_LABELS[entry.state]}
      </span>
      {canRecover ? (
        <div className="media-sync-dialog__actions">
          {entry.state === "unavailable" ? (
            <button
              className="ghost-button offline-media__locate"
              disabled={isBusy || isRelinking}
              onClick={onRetry}
              type="button"
            >
              Retry
            </button>
          ) : null}
          <button
            className="ghost-button offline-media__locate"
            disabled={isBusy || isRelinking}
            onClick={onLocate}
            type="button"
          >
            Locate on disk…
          </button>
        </div>
      ) : null}
    </li>
  );
}
