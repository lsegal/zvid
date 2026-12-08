import type { ClipWarp } from "../clip-warp.ts";
import type { MenuPoint } from "../context-menu.ts";
import type { SessionEffect } from "../fx-stack.ts";
import type { KeyMapping } from "../key-map.ts";
import type {
  LaneSelectionGesture,
  SelectionEditKind,
} from "../lane-selection-gesture.ts";
import type { MediaAvailability, MediaItem, MediaKind } from "../media.ts";
import type { MidiNote } from "../midi-clip.ts";
import type { MidiClipTimeline } from "../midi-clip-timeline.ts";
import type { MidiMapping } from "../midi-map.ts";
import type { SessionEncoding } from "../session-settings.ts";
import type { SourceDropPreviewItem } from "../source-drop-preview.ts";
import type { ClipGroupMember } from "./clip-group-move.ts";
import type { LoopRegion } from "./loop-region.ts";

export type TimelineMode = "musical" | "timecode";

export type TimeSignature = {
  id: string;
  numerator: number;
  denominator: number;
};

export type Lane = {
  id: string;
  name: string;
  colorIndex: number;
  // Layer-wide FX bypass; a missing flag means on.
  fxEnabled?: boolean;
  // Set when the layer is hidden: it draws nothing and takes no Order slot,
  // but can still be a Mask's Target. A missing flag means shown.
  hidden?: boolean;
};

export type SourceTrack = {
  id: string;
  name: string;
  colorIndex: number;
  recordingPaths: string[];
  // Track-wide FX bypass, like a layer's; a missing flag means on.
  fxEnabled?: boolean;
  // Set when the track's video is hidden wherever its clips appear. Its
  // audio still plays.
  hidden?: boolean;
};

export type SourceSpan = {
  id: string;
  sourceTrackId: string;
  label: string;
  mediaPath: string;
  mediaId?: string;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  // Warp markers the source follows instead of playing at 1×.
  warp?: ClipWarp;
  // Set on a clip made from a session's old main audio before its file's
  // length was known; it takes that length once the media reports it.
  fitsMedia?: true;
  // Set on a MIDI clip: its notes, which the MIDI effects on its own stack
  // play (see midi-clip.ts and midi-effects.ts).
  notes?: MidiNote[];
  // Set on a MIDI clip whose Length, loop or Start was set (see
  // midi-clip-timeline.ts); without it the clip plays its notes once.
  midiTimeline?: MidiClipTimeline;
  // Set when the start was split or trimmed away from where its Retime is
  // anchored (see retime-anchor.ts).
  retimeAnchorOffsetSeconds?: number;
  tint: string;
  accent: string;
};

export type ArrangementClip = {
  id: string;
  // "fill" for a media-less fill clip painted by its own (or else its
  // layer's) Color effect, "text" for a text clip styled by its own Text
  // effect, or "fx" for an FX clip whose own stack adjusts what is beneath
  // it; media clips leave it unset.
  kind?: "fill" | "text" | "fx";
  sourceSpanId: string;
  sourceTrackId: string;
  laneId: string;
  label: string;
  mediaPath: string;
  mediaId?: string;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  sourceOffsetSeconds: number;
  sourceWindowStartSeconds: number;
  sourceWindowEndSeconds: number;
  // A media clip shows a window of its source track, not a source clip: the
  // track `sourceOffsetSeconds - sourceSpanOffsetSeconds` seconds after its
  // own position. Its media fields describe the first source clip in that
  // window (see source-track-content.ts). Clips from before this field
  // measure their offset against the span `sourceSpanId` names.
  sourceSpanOffsetSeconds?: number;
  warp?: ClipWarp;
  // Set when the start was split or trimmed away from where its Retime is
  // anchored (see retime-anchor.ts).
  retimeAnchorOffsetSeconds?: number;
  tint: string;
  accent: string;
};

// The right-click menu open on an arrangement clip, empty lane space, the
// uncommitted selection, a source clip, a layer header, a source track label
// or the Audio row, at `anchor` in viewport coordinates.
export type ClipMenuState = { anchor: MenuPoint } & (
  | { kind: "clip"; clipId: string }
  | { kind: "lane"; laneId: string }
  | { kind: "selection" }
  | { kind: "span"; spanId: string }
  | { kind: "layer"; laneId: string }
  | { kind: "source-track"; trackId: string }
  | { kind: "source-lane"; trackId: string; pointerQ?: number }
  | { kind: "audio" }
);

export type TimelineSelection = {
  id: string;
  laneId: string;
  startQ: number;
  durationQ: number;
};

export type DragState =
  | {
      kind: "move";
      pointerId: number;
      clipId: string;
      sourceClipId: string;
      pointerStartX: number;
      originStartQ: number;
      originDurationQ: number;
      originLaneId: string;
      duplicateOnDrag: boolean;
      // A Ctrl/Cmd-press released without dragging jumps to the clip start.
      jumpOnClick: boolean;
      // Picked up by holding a touch, so the clip shows raised.
      lifted?: boolean;
      // A Shift-press, or a press on a selected clip, released without
      // dragging adds the clip to the selection or takes it out (see
      // multi-selection.ts).
      toggleOnClick?: boolean;
      // The other selected clips, when the clip is one of several selected:
      // they move, or duplicate, with it (see clip-group-move.ts).
      group?: ClipGroupMember[];
      // The selected source clips, which a move, not a duplicate, takes
      // the same time offset (#1483).
      spanGroup?: string[];
    }
  | {
      kind: "resize-start";
      pointerId: number;
      clipId: string;
      pointerStartX: number;
      originStartQ: number;
      originDurationQ: number;
    }
  | {
      kind: "resize-end";
      pointerId: number;
      clipId: string;
      pointerStartX: number;
      originStartQ: number;
      originDurationQ: number;
    }
  | {
      kind: "selection";
      pointerId: number;
      laneId: string;
      gesture: LaneSelectionGesture;
      // Where a mouse or pen press was, so a drag off the layer can draw a
      // marquee from there (see useMarqueeSelection). Touch leaves it out.
      pointerStartY?: number;
    }
  // A drawn selection's body or edge pressed to move or resize it. Nothing
  // changes until the pointer passes the click threshold, so a press
  // released before then is a click that keeps the selection.
  | {
      kind: "selection-edit";
      pointerId: number;
      edit: SelectionEditKind;
      pointerStartX: number;
      pointerStartY: number;
      origin: TimelineSelection;
      dragging: boolean;
    };

// A source clip pressed to move it or trim one of its edges. Nothing changes
// until the pointer passes the click threshold, so a press released before
// then is a click.
export type SourceSpanDragState = {
  kind: "move" | "resize-start" | "resize-end";
  pointerId: number;
  spanId: string;
  pointerStartX: number;
  pointerStartY: number;
  // A Ctrl/Cmd-drag moves a copy with this id instead, leaving the span in
  // place.
  duplicateId?: string;
};

export type TimelineDragState = {
  pointerId: number;
  pointerStartX: number;
  originPlayheadQ: number;
  originZoom: number;
  wasPlaying: boolean;
};

export type ExportState = {
  phase: "idle" | "preparing" | "decoding-audio" | "rendering" | "muxing";
  progress: number | null;
  detail: string;
};

export type TimelineViewport = {
  scrollLeft: number;
  clientWidth: number;
  clientHeight: number;
  // Height of the sticky ruler above the arrangement lanes.
  lanesTop: number;
};

// `startQ` is where dropped media starts, set when it was dropped on a track
// row at a timeline position; without it, media goes after the track's last
// clip.
export type SourceTrackDropTarget =
  | {
      kind: "track";
      trackId: string;
      startQ?: number;
    }
  | {
      kind: "new-track";
      startQ?: number;
    };

export type SourceTrackDragPreview = {
  dragKey: string;
  fileCount: number;
  names: string[];
  label: string;
  // `pending` while the browser hides the dragged files, until drop.
  status: "pending" | "loading" | "ready" | "error";
  kind?: MediaKind;
  durationSeconds?: number;
  thumbnailUrl?: string;
  error?: string;
  // Media dragged from the Media drawer; its thumbnail belongs to the media.
  mediaIds?: string[];
  // The clips dropping that media creates, trimmed to its In/Out points.
  items?: SourceDropPreviewItem[];
};

export type CollaborationMode = "idle" | "sharing" | "connected";

export type CollaborationRemoteCursor = {
  clientId: number;
  name: string;
  color: string;
  x: number;
  y: number;
};

export type ProjectState = {
  timelineMode: TimelineMode;
  signatureId: string;
  snapEnabled: boolean;
  bpm: number;
  fps: number;
  canvasWidth: number;
  canvasHeight: number;
  // The export encoding from Session Settings; unset reads as the defaults.
  encoding?: SessionEncoding;
  zoom: number;
  // The loop region playback loops between. Unset when there's none.
  loopRegion?: LoopRegion;
  sessionName: string | null;
  mediaItems: MediaItem[];
  lanes: Lane[];
  sourceTracks: SourceTrack[];
  sourceSpans: SourceSpan[];
  clips: ArrangementClip[];
  effects: SessionEffect[];
  // The session length from the opened session, in frames at `fps`.
  projectDurationFrames?: number;
  // Set on an imported Live set that opened without reading its takes, so
  // its canvas and frame rate are a fallback until its video media is read
  // (see `adoptPendingMediaFormat`). Changing them in Session Settings
  // clears it.
  mediaFormatPending?: boolean;
  // When set, source clips can't be moved, resized or retimed and source
  // tracks can't be deleted or reordered. Unset reads as unlocked.
  sourceTracksLocked?: boolean;
  // Computer keys mapped to buttons in effect devices. Unset when there are
  // none.
  keyMappings?: readonly KeyMapping[];
  // MIDI keys mapped to buttons in effect devices. Unset when there are none.
  midiMappings?: readonly MidiMapping[];
  // Set on every state since sessions got a default Order effect. A restored
  // workspace saved without it is older and gets that Order added.
  orderDefaulted?: boolean;
  // Set on every state since text and fill clips carried their own Text and
  // Color. A restored workspace saved without it is older and has its
  // layers' Text and Color moved onto those clips.
  clipContentEffects?: boolean;
  // Set on every state since clips needed a Gain effect to make sound. A
  // restored workspace saved without it is older and gets a 0 dB Gain on
  // each clip that may have sound.
  audioGainDefaulted?: boolean;
  // Set on every state since MIDI clips carried their own Synth and
  // Arpeggiator effects. A restored workspace saved without it is older and
  // has its source tracks' synths and arpeggiators moved onto their MIDI
  // clips.
  midiClipEffects?: boolean;
  // Set once the state's MIDI clips' MIDI effects are on their tracks. A
  // workspace saved without it has them moved there on boot.
  midiTrackEffects?: boolean;
};

export type LocalMediaOverride = {
  availability?: MediaAvailability;
  previewUrl?: string;
  thumbnailUrl?: string;
  lastError?: string;
};

export type AdoptMediaResult = {
  previewUrl: string;
  warning?: string;
  // What reading the file found, when it was read.
  analyzed?: MediaItem;
};

// Tracks the offline refs of a just-opened session until cache hydration
// settles, so the status bar can report the real outcome.
export type SessionMediaCheck = {
  sessionName: string;
  pendingIds: Set<string>;
  restored: number;
  offline: number;
  analyzingFromDisk: boolean;
  hydratedFromDisk: boolean;
  /** Set when loading resolved overlapping clips. */
  overlapNote: string;
};
