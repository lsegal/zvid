// How a peer's project state becomes this machine's: migrated from older
// builds' shapes, with media fields only this machine may set kept local
// (see collaboration-remote-media.ts and collaboration-sync-policy.ts).

import type { ProjectState } from "./app/types.ts";
import { sanitizeRemoteMediaItems } from "./collaboration-remote-media.ts";
import {
  migrateEffectAnimation,
  migrateEffectModulation,
  migrateMainAudio,
  migrateRenamedEffects,
  stripClipSelectionFlags,
  stripLegacySnapMode,
} from "./project-state-compat.ts";

/** `remote` as this machine applies it, given its current state `local`. */
export function prepareRemoteProjectState(
  remote: ProjectState,
  local: ProjectState,
): ProjectState {
  const migrated = stripLegacySnapMode(
    stripClipSelectionFlags(migrateMainAudio(remote)),
  );
  return {
    ...migrated,
    // A peer's media paths name files on its disk, not this one's, so only
    // this machine's own paths are kept.
    mediaItems: sanitizeRemoteMediaItems(migrated.mediaItems, local.mediaItems),
    // A peer on an older build still sends renamed effects' old names, and
    // animation or modulation settings in an older shape.
    effects: migrateEffectModulation(
      migrateEffectAnimation(migrateRenamedEffects(migrated.effects)),
    ),
  };
}
