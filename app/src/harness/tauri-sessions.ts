// Opens sessions from disk in the Tauri desktop app: Live sets, project
// archives and bare sessions.
import {
  alsMediaCandidatePaths,
  alsMediaSearchDirs,
  alsRecordDirLocator,
  alsSavePath,
  createAlsMediaLocator,
  importAls,
  isAlsSession,
  probeAlsRecordings,
  resolveAlsMedia,
  withFormatNotes,
} from "../als-import";
import { siblingAudioFilename } from "../import/als/convert";
import {
  isProjectArchiveFilename,
  openProjectArchive,
} from "../project-archive-open";
import {
  collectSessionMediaPaths,
  type ServerMediaRef,
  type SessionOpenResponse,
} from "../session";
import { detectOpenedSessionFormat } from "../session-format";
import { basename, type TauriInvoke } from "./tauri-media-ref";
import { probeRecordingFrames } from "./web-media";

type SessionOpenPayload = Omit<SessionOpenResponse, "mediaRefs"> & {
  mediaRefs: Array<Omit<ServerMediaRef, "url">>;
};

type TauriSessionDeps = {
  invoke: TauriInvoke;
  convertFileSrc: (path: string) => string;
  documentDir: () => Promise<string>;
  toMediaRef: (path: string) => ServerMediaRef;
};

// Returns an opener for a session at a path on disk.
export function createTauriSessionOpener({
  invoke,
  convertFileSrc,
  documentDir,
  toMediaRef,
}: TauriSessionDeps) {
  // Which of the media files a session refers to are there, granting the
  // native process's file commands access to them.
  const resolveMedia = (sessionPath: string, paths: string[]) =>
    invoke<boolean[]>("resolve_session_media", { sessionPath, paths });

  // Imports a Live set with its sibling `.wav` mixdown, if any, and locates
  // its recordings in their ZVID Capture record folder, beside the set, in
  // the project's sibling `Recorded` folder, then in Documents/Layers/Recorded.
  const openAlsSession = async (
    bytes: Uint8Array,
    sessionPath: string,
  ): Promise<SessionOpenResponse> => {
    const audioPath = siblingAudioFilename(sessionPath);
    const [audioExists] = await resolveMedia(sessionPath, [audioPath]);
    const audioFilename = audioExists ? audioPath : undefined;
    const imported = await importAls(bytes, sessionPath, { audioFilename });
    const documentsDir = await documentDir().catch(() => undefined);
    const dirs = alsMediaSearchDirs(sessionPath, documentsDir);
    const recordDirOf = alsRecordDirLocator(
      imported,
      sessionPath,
      documentsDir,
    );
    const candidates = alsMediaCandidatePaths(imported, dirs, recordDirOf);
    const exists = await resolveMedia(sessionPath, candidates);
    const found = new Set(candidates.filter((_, index) => exists[index]));
    if (audioFilename) {
      found.add(audioFilename);
    }
    const { session, recordingPaths, layersRecordTracks, summary } =
      resolveAlsMedia(
        imported,
        createAlsMediaLocator(dirs, (path) => found.has(path), recordDirOf),
      );
    const { session: probed, formatNotes } = await probeAlsRecordings(
      session,
      recordingPaths.map(toMediaRef),
      probeRecordingFrames,
      layersRecordTracks,
    );
    return {
      sessionName: basename(sessionPath),
      sessionPath: alsSavePath(sessionPath),
      session: probed,
      mediaRefs: collectSessionMediaPaths(probed).map((path) =>
        found.has(path)
          ? toMediaRef(path)
          : { ...toMediaRef(path), url: "", exists: false },
      ),
      alsImport: withFormatNotes(summary, formatNotes),
    };
  };

  // Opens a project archive with its bundled media. Media it doesn't
  // bundle is looked up on disk, as a bare session's is.
  const openArchiveSession = async (
    bytes: Uint8Array,
    sessionPath: string,
  ): Promise<SessionOpenResponse> => {
    const payload = await openProjectArchive(bytes, basename(sessionPath));
    const missing = payload.mediaRefs
      .filter((ref) => !ref.exists)
      .map((ref) => ref.path);
    const exists = missing.length
      ? await resolveMedia(sessionPath, missing)
      : [];
    const found = new Set(missing.filter((_, index) => exists[index]));
    const mediaRefs = payload.mediaRefs.map((ref) =>
      found.has(ref.path) ? toMediaRef(ref.path) : ref,
    );
    return {
      ...payload,
      sessionPath,
      session: await detectOpenedSessionFormat(
        payload.session,
        mediaRefs,
        probeRecordingFrames,
      ),
      mediaRefs,
    };
  };

  return async (path: string): Promise<SessionOpenResponse> => {
    // An archive is gzip too, so it is checked before a Live set.
    if (isProjectArchiveFilename(path)) {
      const bytes = await invoke<number[]>("read_file_bytes", {
        path,
      });
      return openArchiveSession(new Uint8Array(bytes), path);
    }

    const prefix = new Uint8Array(
      await invoke<number[]>("read_file_prefix", {
        path,
        length: 2,
      }),
    );
    if (isAlsSession(prefix, path)) {
      const bytes = await invoke<number[]>("read_file_bytes", {
        path,
      });
      return openAlsSession(new Uint8Array(bytes), path);
    }

    const payload = await invoke<SessionOpenPayload>("open_session", {
      sessionPath: path,
    });
    const mediaRefs = payload.mediaRefs.map((ref) => ({
      ...ref,
      url: ref.exists ? convertFileSrc(ref.path) : "",
    }));
    return {
      ...payload,
      session: await detectOpenedSessionFormat(
        payload.session,
        mediaRefs,
        probeRecordingFrames,
      ),
      mediaRefs,
    };
  };
}
