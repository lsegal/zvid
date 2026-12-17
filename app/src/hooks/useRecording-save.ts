import type { Dispatch, SetStateAction } from "react";
import { PALETTE } from "../app/constants.ts";
import type { ProjectState, SourceTrack } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import type { ImportNoticeContent } from "../components/ImportNotice";
import { getHarness } from "../harness";
import type { MediaItem } from "../media";
import {
  addRecordedMidiTakes,
  addRecordedTakes,
  remuxRecording,
} from "../recording/recorded-takes.ts";
import type { FinishedTake } from "../recording/recording-session.ts";
import {
  type SaveTakesResult,
  saveRecordedTakes,
} from "../recording/save-recorded-takes.ts";
import type { ActivePass } from "./useRecording-pass.ts";

export type SaveTakesContext = {
  trackName: (trackId: string) => string;
  sourceTracksRef: { current: SourceTrack[] };
  mediaItemCount: number;
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  seedLocalMediaItems: (items: MediaItem[]) => void;
  cacheLocalMediaItems: (items: MediaItem[]) => Promise<void>;
  setSourceTracksCollapsed: (collapsed: boolean) => void;
  setStatus: Dispatch<SetStateAction<string>>;
  setFailureNotice: Dispatch<SetStateAction<ImportNoticeContent | null>>;
};

function savedTakesStatus({ items, unanalyzed, failures }: SaveTakesResult) {
  return [
    items.length ? `Recorded ${pluralize(items.length, "clip")}.` : "",
    unanalyzed
      ? `${pluralize(unanalyzed, "clip")} couldn't be analyzed and will be analyzed again later.`
      : "",
    failures.length
      ? `Couldn't keep ${pluralize(failures.length, "recording")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function failureNoticeFor(
  { failures }: SaveTakesResult,
  trackName: (trackId: string) => string,
): ImportNoticeContent | null {
  return failures.length
    ? {
        tone: "error",
        title: `Couldn't keep ${pluralize(failures.length, "recording")}`,
        lines: failures.map(
          ({ trackId, message }) => `${trackName(trackId)}: ${message}.`,
        ),
      }
    : null;
}

// Saves a media pass's finished takes into the session's media like an
// import, placing them as clips.
export async function saveRecordingTakes(
  ctx: SaveTakesContext,
  pass: ActivePass,
  finished: FinishedTake[],
) {
  const { trackName, setStatus } = ctx;
  setStatus(
    finished.length
      ? `Saving ${pluralize(finished.length, "recording")}...`
      : "Recording stopped before anything was captured.",
  );
  const result = await saveRecordedTakes(pass, finished, {
    trackName,
    hasTrack: (trackId) =>
      ctx.sourceTracksRef.current.some((track) => track.id === trackId),
    remux: remuxRecording,
    analyze: async (file, index) => {
      const [item] = await getHarness().analyzeMedia(
        { kind: "files", files: [file] },
        PALETTE,
        ctx.mediaItemCount + index,
      );
      return item;
    },
    createPreviewUrl: (file) => URL.createObjectURL(file),
    palettes: PALETTE,
    place: (placed) =>
      ctx.commitProjectChange("Record", (current) =>
        addRecordedTakes(current, placed),
      ),
  });
  const { items } = result;
  if (items.length) {
    ctx.seedLocalMediaItems(items);
    void ctx.cacheLocalMediaItems(items);
    ctx.setSourceTracksCollapsed(false);
  }
  setStatus(savedTakesStatus(result));
  ctx.setFailureNotice(failureNoticeFor(result, trackName));
}

// Places a MIDI pass's notes as a clip on each of its tracks.
export function saveMidiPass(
  ctx: Pick<
    SaveTakesContext,
    "commitProjectChange" | "setSourceTracksCollapsed" | "setStatus"
  >,
  pass: ActivePass & { midiTake: NonNullable<ActivePass["midiTake"]> },
) {
  const { notes, durationQ } = pass.midiTake.finish();
  if (notes.length) {
    ctx.commitProjectChange("Record", (current) =>
      addRecordedMidiTakes(
        current,
        pass.trackIds.map((trackId) => ({
          trackId,
          id: `source-span-${crypto.randomUUID()}`,
          startQ: pass.startQ,
          durationQ,
          notes,
        })),
      ),
    );
    ctx.setSourceTracksCollapsed(false);
  }
  ctx.setStatus(
    notes.length
      ? `Recorded ${pluralize(pass.trackIds.length, "MIDI clip")}.`
      : "Recording stopped before any notes were played.",
  );
}
