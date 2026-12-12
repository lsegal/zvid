// Reads the boxes of an exported MP4 in Node, so specs can check what the
// container says without ffprobe on the runner.

export type BoxRange = { start: number; end: number };

// Returns the payload of the first `type` box in data[start, end).
export function findBox(
  data: Buffer,
  start: number,
  end: number,
  type: string,
): BoxRange | null {
  let offset = start;
  while (offset + 8 <= end) {
    // A 32-bit size of 1 means a 64-bit size follows the type.
    const extended = data.readUInt32BE(offset) === 1;
    const header = extended ? 16 : 8;
    const size = extended
      ? Number(data.readBigUInt64BE(offset + 8))
      : data.readUInt32BE(offset);
    if (size < header || offset + size > end) return null;
    if (data.toString("latin1", offset + 4, offset + 8) === type)
      return { start: offset + header, end: offset + size };
    offset += size;
  }
  return null;
}

// Follows a path of nested boxes from `box`, throwing when one is missing.
export function boxPath(data: Buffer, box: BoxRange, types: string[]) {
  let current = box;
  for (const type of types) {
    const next = findBox(data, current.start, current.end, type);
    if (!next) throw new Error(`MP4 has no ${type} box`);
    current = next;
  }
  return current;
}

// Every `type` box directly inside `box`.
function findBoxes(data: Buffer, box: BoxRange, type: string) {
  const boxes: BoxRange[] = [];
  let offset = box.start;
  for (;;) {
    const next = findBox(data, offset, box.end, type);
    if (!next) return boxes;
    boxes.push(next);
    offset = next.end;
  }
}

// mvhd and mdhd: version and flags, creation and modification times, then
// the timescale and duration. The times and duration are 64-bit in version 1.
function readTimescaleAndDuration(data: Buffer, box: BoxRange) {
  const version = data.readUInt8(box.start);
  const field = version === 1 ? 8 : 4;
  const timescaleAt = box.start + 4 + field * 2;
  const durationAt = timescaleAt + 4;
  return {
    timescale: data.readUInt32BE(timescaleAt),
    duration:
      version === 1
        ? Number(data.readBigUInt64BE(durationAt))
        : data.readUInt32BE(durationAt),
  };
}

export type Mp4Track = {
  handler: string;
  timescale: number;
  // mdhd's duration, in the track's timescale.
  duration: number;
  // stts: runs of samples that share a duration.
  sampleRuns: { count: number; delta: number }[];
  // The first edit's media_time, in the track's timescale, when the track
  // has an edit list.
  editMediaTime: number | null;
};

export type Mp4Summary = {
  // mvhd's timescale and duration.
  timescale: number;
  duration: number;
  tracks: Mp4Track[];
};

export function readMp4(mp4: Buffer): Mp4Summary {
  const moov = boxPath(mp4, { start: 0, end: mp4.length }, ["moov"]);
  const movie = readTimescaleAndDuration(
    mp4,
    boxPath(mp4, moov, ["mvhd"]),
  );
  const tracks = findBoxes(mp4, moov, "trak").map((trak): Mp4Track => {
    const mdia = boxPath(mp4, trak, ["mdia"]);
    // hdlr: version and flags, pre_defined, then the handler type.
    const hdlr = boxPath(mp4, mdia, ["hdlr"]);
    const handler = mp4.toString("latin1", hdlr.start + 8, hdlr.start + 12);
    const media = readTimescaleAndDuration(mp4, boxPath(mp4, mdia, ["mdhd"]));
    // stts: version and flags, entry count, then count/delta pairs.
    const stts = boxPath(mp4, mdia, ["minf", "stbl", "stts"]);
    const entries = mp4.readUInt32BE(stts.start + 4);
    const sampleRuns = Array.from({ length: entries }, (_, index) => ({
      count: mp4.readUInt32BE(stts.start + 8 + index * 8),
      delta: mp4.readUInt32BE(stts.start + 12 + index * 8),
    }));
    // elst: version and flags, entry count, then segment_duration and
    // media_time, 64-bit each in version 1.
    const edts = findBox(mp4, trak.start, trak.end, "edts");
    const elst = edts && findBox(mp4, edts.start, edts.end, "elst");
    let editMediaTime: number | null = null;
    if (elst && mp4.readUInt32BE(elst.start + 4) > 0) {
      editMediaTime =
        mp4.readUInt8(elst.start) === 1
          ? Number(mp4.readBigInt64BE(elst.start + 16))
          : mp4.readInt32BE(elst.start + 12);
    }
    return { handler, ...media, sampleRuns, editMediaTime };
  });
  return { ...movie, tracks };
}

export function videoTrack(summary: Mp4Summary) {
  const track = summary.tracks.find((candidate) => candidate.handler === "vide");
  if (!track) throw new Error("MP4 has no video track");
  return track;
}

// The number of samples (frames, for video) in a track.
export function sampleCount(track: Mp4Track) {
  return track.sampleRuns.reduce((total, run) => total + run.count, 0);
}
