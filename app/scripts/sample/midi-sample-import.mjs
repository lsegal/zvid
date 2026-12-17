// `--import` for build-midi-sample.mjs: reads a .zvd saved from zvid,
// copies its media into the sample and writes its session as the sample's
// template.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  MEDIA,
  MEDIA_DIR,
  SESSION_FILE,
  samplePath,
} from "./midi-sample-media.mjs";

// The files of a .zvd: a gzipped ustar archive of `project.json` and
// `media/*`.
function readZvd(file) {
  const tar = gunzipSync(readFileSync(file));
  const entries = new Map();
  const field = (block, start, length) =>
    block
      .subarray(start, start + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    const name = field(header, 0, 100);
    if (!name) {
      break;
    }
    const prefix = field(header, 345, 155);
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    const type = field(header, 156, 1);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (type === "" || type === "0") {
      entries.set(prefix ? `${prefix}/${name}` : name, Buffer.from(body));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

// Rewrites every string `media/<source>` (and `Custom:media/<source>`) in
// `value` as the sample path of that file.
function remapMedia(value) {
  if (typeof value === "string") {
    return remapMediaPath(value);
  }
  if (Array.isArray(value)) {
    return value.map(remapMedia);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, remapMedia(item)]),
    );
  }
  return value;
}

function remapMediaPath(value) {
  for (const media of MEDIA) {
    const from = `media/${media.source}`;
    if (value === from || value.endsWith(`:${from}`)) {
      return value.slice(0, -from.length) + samplePath(media.file);
    }
  }
  if (/(^|:)media\//.test(value)) {
    throw new Error(`No sample media for ${value}; add it to MEDIA.`);
  }
  return value;
}

// `effects` with each source clip's stack moved to its track (#1626). A track
// has one instrument chain, so at most one of its clips may have a stack.
function moveClipEffectsToTracks(effects, clips) {
  const trackOfStack = new Map(
    clips.map((clip) => [`source-clip:source-${clip.id}`, clip.trackId]),
  );
  const stackOfTrack = new Map();
  return effects.map((effect) => {
    if (!effect.trackId.startsWith("source-clip:")) {
      return effect;
    }
    const trackId = trackOfStack.get(effect.trackId);
    if (!trackId) {
      throw new Error(`No sample clip for the stack ${effect.trackId}`);
    }
    const other = stackOfTrack.get(trackId);
    if (other && other !== effect.trackId) {
      throw new Error(`${other} and ${effect.trackId} share a track`);
    }
    stackOfTrack.set(trackId, effect.trackId);
    return { ...effect, trackId: `source-track:${trackId}` };
  });
}

// The session as the sample opens it: at the start, with nothing selected, and
// its sound on its tracks. The timeline keeps the zoom it was saved at (90%,
// #1467).
export function normalizeSession(session) {
  const strip = (value) => {
    if (Array.isArray(value)) {
      return value.map(strip);
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== "selected")
          .map(([key, item]) => [key, strip(item)]),
      );
    }
    return value;
  };
  return {
    ...strip(session),
    effects: moveClipEffectsToTracks(session.effects, session.clips),
    playPosition: 0,
    playStartPosition: 0,
    midiTrackEffects: true,
  };
}

export function importZvd(file) {
  const entries = readZvd(file);
  const project = entries.get("project.json");
  if (!project) {
    throw new Error(`${file} has no project.json`);
  }
  mkdirSync(MEDIA_DIR, { recursive: true });
  for (const media of MEDIA) {
    const bytes = entries.get(`media/${media.source}`);
    if (bytes) {
      writeFileSync(resolve(MEDIA_DIR, media.file), bytes);
    }
  }
  const session = normalizeSession(
    remapMedia(JSON.parse(project.toString("utf8"))),
  );
  writeFileSync(SESSION_FILE, `${JSON.stringify(session, null, 2)}\n`);
}
