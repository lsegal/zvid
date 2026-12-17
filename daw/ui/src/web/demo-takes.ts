// The harness's demo takes, which the web driver starts with.

import type { TakeInfo } from "../ipc/types.ts";
import { rfc3339Utc } from "./mock-backend.ts";

/** File the demo takes and new takes point at, as in the harness. */
export const DEMO_CLIP = "demo-take-v2.mp4";

/**
 * The harness's demo takes: two placed takes and one whose file moved away,
 * relative to `now`.
 */
export function demoTakes(now = Date.now()): TakeInfo[] {
  const take = (
    id: string,
    filename: string,
    minutesAgo: number,
    durationSec: number,
    beats: number | null,
  ): TakeInfo => ({
    id,
    filename,
    createdAt: rfc3339Utc(now - minutesAgo * 60_000),
    durationSec,
    fileOffsetSec: durationSec / 6,
    transportStartBeats: beats,
    timeSignature: beats === null ? null : [4, 4],
    unanchored: beats === null,
    missing: filename !== DEMO_CLIP,
  });
  return [
    take("demo-3", "moved-away.mp4", 26 * 60, 12, null),
    take("demo-2", DEMO_CLIP, 10, 72, 0),
    take("demo-1", DEMO_CLIP, 5, 36, 64),
  ];
}
