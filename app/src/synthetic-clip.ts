// Shared shape for arrangement clips with no media (fill, text and FX
// clips). They carry the same timing fields as media clips, so moving,
// trimming, copying, splitting and undo treat them like any other clip.

export type SyntheticClip<Kind extends string> = {
  id: string;
  kind: Kind;
  sourceSpanId: string;
  sourceTrackId: string;
  laneId: string;
  label: string;
  mediaPath: string;
  mediaId?: undefined;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  sourceOffsetSeconds: number;
  sourceWindowStartSeconds: number;
  sourceWindowEndSeconds: number;
  tint: string;
  accent: string;
};

export type SyntheticClipOptions = {
  id: string;
  laneId: string;
  startQ: number;
  durationQ: number;
  bpm: number;
  tint: string;
  accent: string;
};

export function isClipOfKind(clip: object | undefined, kind: string) {
  return clip !== undefined && "kind" in clip && clip.kind === kind;
}

export function createSyntheticClip<Kind extends string>(
  kind: Kind,
  label: string,
  { id, laneId, startQ, durationQ, bpm, tint, accent }: SyntheticClipOptions,
): SyntheticClip<Kind> {
  const durationSeconds = (Math.max(0, durationQ) * 60) / bpm;
  return {
    id,
    kind,
    sourceSpanId: "",
    sourceTrackId: "",
    laneId,
    label,
    mediaPath: "",
    startQ,
    durationSeconds,
    trimStartSeconds: 0,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: durationSeconds,
    tint,
    accent,
  };
}
