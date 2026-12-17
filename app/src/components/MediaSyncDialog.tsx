import { useState } from "react";
import {
  type MediaRelinkCandidate,
  pickRelinkCandidates,
} from "../media-relink";
import type { MediaSyncEntry, MediaSyncSummary } from "../media-sync";
import { forcedRelinkWarning, type RelinkReport } from "../relink";
import { type MediaSyncPeer, MediaSyncRow } from "./MediaSyncRow";
import type { PendingForcedLink } from "./OfflineMediaConfirm";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export type { MediaSyncPeer } from "./MediaSyncRow";

type MediaSyncDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: MediaSyncEntry[];
  summary: MediaSyncSummary;
  // The collaborator media comes from, when there is only one.
  peer?: MediaSyncPeer;
  relinkingIds: ReadonlySet<string>;
  retryMedia: (mediaId: string) => void;
  relinkMediaItem: (
    itemId: string,
    candidate: MediaRelinkCandidate,
  ) => Promise<RelinkReport>;
};

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Lists every session media item with its live sync state and transfer
 * progress, while in a shared session or while a sample's media downloads.
 * It doesn't block the editor: items no peer could serve, or whose download
 * failed, can be retried or located on disk.
 */
export function MediaSyncDialog({
  open,
  onOpenChange,
  ...props
}: MediaSyncDialogProps) {
  return (
    <Dialog modal={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="offline-media-dialog media-sync-dialog"
        onInteractOutside={(event) => event.preventDefault()}
      >
        <MediaSyncDialogBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

function MediaSyncDialogBody({
  entries,
  summary,
  peer,
  relinkingIds,
  retryMedia,
  relinkMediaItem,
}: Omit<MediaSyncDialogProps, "open" | "onOpenChange">) {
  const [showReady, setShowReady] = useState(false);
  const [pendingForcedLink, setPendingForcedLink] =
    useState<PendingForcedLink | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const pending = entries.filter((entry) => entry.state !== "ready");
  const ready = entries.filter((entry) => entry.state === "ready");
  const remaining = summary.syncing + summary.offline;
  const failedDownloads = entries.filter(
    (entry) => entry.state === "unavailable" && entry.source === "url",
  ).length;

  async function linkItem(itemId: string, candidate: MediaRelinkCandidate) {
    setPendingForcedLink(null);
    setIsBusy(true);
    try {
      await relinkMediaItem(itemId, candidate);
    } finally {
      setIsBusy(false);
    }
  }

  async function handleLocate(entry: MediaSyncEntry) {
    const item = entry.item;
    if (!item) {
      return;
    }
    const candidate = (await pickRelinkCandidates("file"))?.[0];
    if (!candidate) {
      return;
    }
    if (forcedRelinkWarning(item, candidate)) {
      setPendingForcedLink({ itemId: item.id, candidate });
      return;
    }
    await linkItem(item.id, candidate);
  }

  function renderRow(entry: MediaSyncEntry) {
    return (
      <MediaSyncRow
        confirm={
          pendingForcedLink?.itemId === entry.id ? pendingForcedLink : null
        }
        entry={entry}
        isBusy={isBusy}
        isRelinking={relinkingIds.has(entry.id)}
        key={entry.id}
        onCancelConfirm={() => setPendingForcedLink(null)}
        onLink={(itemId, candidate) => void linkItem(itemId, candidate)}
        onLocate={() => void handleLocate(entry)}
        onRetry={() => retryMedia(entry.id)}
        peer={peer}
      />
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Media Sync</DialogTitle>
        <DialogDescription>
          {summary.syncing
            ? `${summary.percent}% ${summary.loading ? "loaded" : "synced"} · ${pluralize(remaining, "file")} remaining`
            : summary.offline
              ? failedDownloads === summary.offline
                ? `${pluralize(failedDownloads, "file")} could not be downloaded.`
                : `${pluralize(summary.offline, "file")} no connected peer could send.`
              : "All session media is ready."}
        </DialogDescription>
      </DialogHeader>

      {summary.syncing ? (
        <div
          aria-label="Overall media sync progress"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={summary.percent}
          className="media-sync-dialog__bar media-sync-dialog__bar--overall"
          role="progressbar"
        >
          <span
            className="media-sync-dialog__bar-fill"
            style={{ width: `${summary.percent}%` }}
          />
        </div>
      ) : null}

      <ul className="offline-media__list">
        {pending.map(renderRow)}
        {ready.length ? (
          <li className="media-sync-dialog__ready">
            <button
              aria-expanded={showReady}
              className="offline-media__toggle"
              onClick={() => setShowReady((current) => !current)}
              type="button"
            >
              {`${ready.length} ready`}
            </button>
          </li>
        ) : null}
        {showReady ? ready.map(renderRow) : null}
      </ul>

      <DialogFooter className="offline-media__footer">
        <DialogClose asChild>
          <button className="ghost-button ghost-button--accent" type="button">
            Close
          </button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
