import type { MediaItem } from "../media";
import type { MediaRelinkCandidate } from "../media-relink";
import { mediaDisplayName, relinkCandidateFile } from "../relink";

// A file picked for an item that it does not look like, waiting for the user
// to link it anyway.
export type PendingForcedLink = {
  itemId: string;
  candidate: MediaRelinkCandidate;
};

export function fileBasename(path: string) {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

// The row's "Link X in place of Y?" prompt, shared by the Offline Media and
// Media Sync dialogs.
export function ForcedLinkConfirm({
  pending,
  item,
  isBusy,
  onLink,
  onCancel,
}: {
  pending: PendingForcedLink;
  item: MediaItem;
  isBusy: boolean;
  onLink: (pending: PendingForcedLink) => void;
  onCancel: () => void;
}) {
  return (
    <div className="offline-media__confirm">
      <span>
        Link <code>{fileBasename(relinkCandidateFile(pending.candidate))}</code>{" "}
        in place of <code>{mediaDisplayName(item)}</code>?
      </span>
      <button
        className="ghost-button ghost-button--accent"
        disabled={isBusy}
        onClick={() => onLink(pending)}
        type="button"
      >
        Link
      </button>
      <button className="ghost-button" onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  );
}
