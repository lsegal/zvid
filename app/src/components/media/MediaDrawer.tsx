import { XMarkIcon } from "@heroicons/react/24/solid";
import { type ReactNode, useEffect } from "react";
import type { MediaDrawerState } from "../../hooks/useMediaDrawer.ts";
import type { SessionLibraryState } from "../../hooks/useSessionLibrary.ts";
import type { MediaItem } from "../../media";
import type { RemoteMediaProgressMap } from "../../remote-media-sync";
import type { TimeValueFormat } from "../../time-value.ts";
import { MediaDrawerMediaTab } from "./MediaDrawer-media-tab.tsx";
import {
  needsDetailsBackfill,
  useMediaThumbnails,
} from "./MediaDrawer-thumbnails.ts";
import { RecordTab } from "./RecordTab";
import { SessionsTab } from "./SessionsTab";
import "./media-drawer.css";

export const MEDIA_DRAWER_ID = "media-drawer";

type MediaDrawerProps = {
  drawer: MediaDrawerState;
  library: SessionLibraryState;
  mediaItems: MediaItem[];
  remoteMediaProgress: RemoteMediaProgressMap;
  prefersReducedMotion: boolean;
  // Durations in the details pane read in the timeline's format.
  timeFormat: TimeValueFormat;
  onImport: () => void;
  // Double-click or Enter: preview the media in the preview pane's Media tab.
  onOpenMedia: (mediaId: string) => void;
  // The selected media can be read here but was saved without file details.
  onBackfillMediaDetails: (mediaId: string) => void;
};

// The Media tab's header: Icons / List and the close button.
function MediaDrawerHeader({
  drawer,
  closeButton,
}: {
  drawer: MediaDrawerState;
  closeButton: ReactNode;
}) {
  const { view } = drawer;
  return (
    <div className="media-drawer__header">
      <div className="segmented-control">
        {(["icons", "list"] as const).map((option) => (
          <button
            aria-pressed={view === option}
            className={view === option ? "is-active" : ""}
            key={option}
            onClick={() => drawer.setView(option)}
            type="button"
          >
            {option === "icons" ? "Icons" : "List"}
          </button>
        ))}
      </div>
      {closeButton}
    </div>
  );
}

// The Media drawer at the left of the timeline: every linked media item in a
// Finder-like icon or list view, with search, a thumbnail size slider, the
// item count and the selected item's details, plus the handle that resizes
// it. Its Sessions tab, picked from the timeline toolbar's Sessions | Media |
// Record switch, lists the Sessions library, and its Record tab sets the
// default camera and mic to record from. Media files dropped on the Media tab
// import into the session, and a drag left of the timeline springs it open.
export function MediaDrawer({
  drawer,
  library,
  mediaItems,
  remoteMediaProgress,
  prefersReducedMotion,
  timeFormat,
  onImport,
  onOpenMedia,
  onBackfillMediaDetails,
}: MediaDrawerProps) {
  const { isOpen, tab, selectedMediaId } = drawer;
  const getThumbnailUrl = useMediaThumbnails(isOpen, mediaItems);

  const selectedMedia = mediaItems.find(
    (media) => media.id === selectedMediaId,
  );
  const selectedMediaIdToBackfill = needsDetailsBackfill(isOpen, selectedMedia)
    ? selectedMedia?.id
    : undefined;
  useEffect(() => {
    if (selectedMediaIdToBackfill) {
      onBackfillMediaDetails(selectedMediaIdToBackfill);
    }
  }, [onBackfillMediaDetails, selectedMediaIdToBackfill]);

  // The Media tab shows it in the header beside Icons / List, the Sessions
  // and Record tabs in their title rows.
  const closeButton = (
    <button
      aria-label="Close media drawer"
      className="media-drawer__close"
      onClick={() => drawer.setOpen(false)}
      type="button"
    >
      <XMarkIcon aria-hidden="true" />
    </button>
  );

  function renderTab() {
    if (tab === "sessions") {
      return <SessionsTab closeButton={closeButton} library={library} />;
    }
    if (tab === "record") {
      return isOpen ? (
        <RecordTab
          closeButton={closeButton}
          onRequest={drawer.requestRecordInputs}
          requested={drawer.recordRequested}
        />
      ) : null;
    }
    return (
      <MediaDrawerMediaTab
        drawer={drawer}
        getThumbnailUrl={getThumbnailUrl}
        mediaItems={mediaItems}
        onImport={onImport}
        onOpenMedia={onOpenMedia}
        prefersReducedMotion={prefersReducedMotion}
        remoteMediaProgress={remoteMediaProgress}
        selectedMedia={selectedMedia}
        timeFormat={timeFormat}
      />
    );
  }

  return (
    <div
      className={[
        "media-drawer-column",
        isOpen ? "is-open" : "",
        drawer.isResizing ? "is-resizing" : "",
        drawer.isDropTarget ? "is-drop-target" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ ["--media-drawer-width" as string]: `${drawer.width}px` }}
    >
      <aside
        aria-hidden={!isOpen}
        aria-label={tab === "sessions" ? "Sessions" : "Media"}
        className="media-drawer"
        // Media files dropped on the Media tab link their media without
        // making clips.
        data-media-bin-drop-target={isOpen && tab === "media" ? "" : undefined}
        id={MEDIA_DRAWER_ID}
        inert={!isOpen}
      >
        <div className="media-drawer__panel">
          {tab === "media" ? (
            <MediaDrawerHeader closeButton={closeButton} drawer={drawer} />
          ) : null}
          {renderTab()}
        </div>
      </aside>
      <hr
        aria-label="Resize media drawer"
        aria-orientation="vertical"
        aria-valuemax={drawer.maxWidth}
        aria-valuemin={drawer.minWidth}
        aria-valuenow={drawer.width}
        className="media-drawer-resize-handle"
        hidden={!isOpen}
        onDoubleClick={drawer.resetWidth}
        onKeyDown={drawer.handleResizeKeyDown}
        onPointerCancel={drawer.handleResizePointerEnd}
        onPointerDown={drawer.handleResizePointerDown}
        onPointerMove={drawer.handleResizePointerMove}
        onPointerUp={drawer.handleResizePointerEnd}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
      />
    </div>
  );
}
