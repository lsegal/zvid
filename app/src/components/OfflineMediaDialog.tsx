import { useEffect, useState } from "react";
import type { MediaItem } from "../media";
import {
  type MediaRelinkCandidate,
  pickRelinkCandidates,
} from "../media-relink";
import {
  forcedRelinkWarning,
  type OfflineMediaEntry,
  type RelinkReport,
} from "../relink";
import type { PendingForcedLink } from "./OfflineMediaConfirm";
import { OfflineMediaReport, pluralize } from "./OfflineMediaReport";
import { type ItemOutcome, OfflineMediaRow } from "./OfflineMediaRow";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

type OfflineMediaDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  offlineMedia: OfflineMediaEntry[];
  mediaItemsById: Map<string, MediaItem>;
  relinkingIds: ReadonlySet<string>;
  canLocateFolder: boolean;
  relinkMedia: (candidates: MediaRelinkCandidate[]) => Promise<RelinkReport>;
  relinkMediaItem: (
    itemId: string,
    candidate: MediaRelinkCandidate,
  ) => Promise<RelinkReport>;
};

/**
 * Lists every offline media file and lets the user locate each one, or
 * several at once, keeping relinked rows in place so each result stays
 * visible until the dialog is dismissed.
 */
export function OfflineMediaDialog({
  open,
  onOpenChange,
  ...props
}: OfflineMediaDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="offline-media-dialog">
        {/* Mounted only while open, so each opening starts from a fresh list. */}
        <OfflineMediaDialogBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

function OfflineMediaDialogBody({
  offlineMedia,
  mediaItemsById,
  relinkingIds,
  canLocateFolder,
  relinkMedia,
  relinkMediaItem,
}: Omit<OfflineMediaDialogProps, "open" | "onOpenChange">) {
  const [rows, setRows] = useState(offlineMedia);
  const [outcomes, setOutcomes] = useState<Record<string, ItemOutcome>>({});
  const [report, setReport] = useState<RelinkReport | null>(null);
  const [showReportDetails, setShowReportDetails] = useState(false);
  const [pendingForcedLink, setPendingForcedLink] =
    useState<PendingForcedLink | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Relinked media leaves `offlineMedia`, but its row stays so the user can
  // see what changed; media that goes offline while open is appended.
  useEffect(() => {
    setRows((current) => {
      const latest = new Map(
        offlineMedia.map((entry) => [entry.item.id, entry]),
      );
      const known = new Set(current.map((entry) => entry.item.id));
      const added = offlineMedia.filter((entry) => !known.has(entry.item.id));
      const refreshed = current.map(
        (entry) => latest.get(entry.item.id) ?? entry,
      );
      const changed =
        added.length > 0 ||
        refreshed.some((entry, index) => entry !== current[index]);
      return changed ? [...refreshed, ...added] : current;
    });
  }, [offlineMedia]);

  function recordOutcomes(next: RelinkReport) {
    const itemOutcomes = next.outcomes.filter(
      (outcome): outcome is ItemOutcome => "item" in outcome,
    );
    if (!itemOutcomes.length) {
      return;
    }
    setOutcomes((current) => {
      const updated = { ...current };
      for (const outcome of itemOutcomes) {
        updated[outcome.item.id] = outcome;
      }
      return updated;
    });
  }

  async function runAction(action: () => Promise<void>) {
    setIsBusy(true);
    try {
      await action();
    } finally {
      setIsBusy(false);
    }
  }

  async function handleLocateBatch(mode: "files" | "folder") {
    const candidates = await pickRelinkCandidates(mode);
    if (!candidates) {
      return;
    }

    await runAction(async () => {
      const next = await relinkMedia(candidates);
      recordOutcomes(next);
      setReport(next);
      setShowReportDetails(false);
    });
  }

  async function handleLocateItem(entry: OfflineMediaEntry) {
    const candidates = await pickRelinkCandidates("file");
    const candidate = candidates?.[0];
    if (!candidate) {
      return;
    }

    if (forcedRelinkWarning(entry.item, candidate)) {
      setPendingForcedLink({ itemId: entry.item.id, candidate });
      return;
    }
    await linkItem(entry.item.id, candidate);
  }

  async function linkItem(itemId: string, candidate: MediaRelinkCandidate) {
    setPendingForcedLink(null);
    await runAction(async () => {
      recordOutcomes(await relinkMediaItem(itemId, candidate));
    });
  }

  const missingCount = offlineMedia.length;
  const unresolved = report
    ? report.outcomes.filter(
        (outcome) =>
          outcome.status === "unmatched" || outcome.status === "ambiguous",
      )
    : [];

  return (
    <>
      <DialogHeader>
        <DialogTitle>Offline Media</DialogTitle>
        <DialogDescription>
          {missingCount
            ? `${pluralize(missingCount, "file")} can't be found. Locate them to restore playback.`
            : "Linked files stay listed until you close this dialog."}
        </DialogDescription>
      </DialogHeader>

      {missingCount === 0 ? (
        <p className="offline-media__banner offline-media__banner--success">
          All media is linked ✓
        </p>
      ) : null}

      {report ? (
        <OfflineMediaReport
          expanded={showReportDetails}
          onToggle={() => setShowReportDetails((current) => !current)}
          report={report}
          unresolved={unresolved}
        />
      ) : null}

      <ul className="offline-media__list">
        {rows.map((entry) => {
          const itemId = entry.item.id;
          return (
            <OfflineMediaRow
              entry={entry}
              isBusy={isBusy}
              isRelinking={relinkingIds.has(itemId)}
              key={itemId}
              live={mediaItemsById.get(itemId)}
              onCancelLink={() => setPendingForcedLink(null)}
              onLink={(id, candidate) => void linkItem(id, candidate)}
              onLocate={(item) => void handleLocateItem(item)}
              outcome={outcomes[itemId]}
              pending={
                pendingForcedLink?.itemId === itemId ? pendingForcedLink : null
              }
            />
          );
        })}
      </ul>

      <DialogFooter className="offline-media__footer">
        <button
          className="ghost-button"
          disabled={isBusy || !missingCount}
          onClick={() => void handleLocateBatch("files")}
          type="button"
        >
          Locate Files…
        </button>
        {canLocateFolder ? (
          <button
            className="ghost-button"
            disabled={isBusy || !missingCount}
            onClick={() => void handleLocateBatch("folder")}
            type="button"
          >
            Locate Folder…
          </button>
        ) : null}
        <DialogClose asChild>
          <button className="ghost-button ghost-button--accent" type="button">
            Done
          </button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
