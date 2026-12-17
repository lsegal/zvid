// Dev server handlers that open a session (a `.zvd` file or an Ableton Live
// set) from disk or from uploaded contents.
import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import {
  type AlsImportSummary,
  alsMainAudioPath,
  alsMediaSearchDirs,
  alsSavePath,
  createAlsMediaLocator,
  importAls,
  isAlsSession,
  resolveAlsMedia,
} from "../../src/als-import.ts";
import { readJsonBody, writeError, writeJson } from "./http.ts";
import {
  collectSessionMedia,
  type ProjectSession,
  type RegisteredMedia,
  registerMedia,
} from "./media-registry.ts";

type SessionOpenPayload = {
  session: ProjectSession;
  sessionName: string;
  mediaRefs: RegisteredMedia[];
  sessionPath?: string;
  alsImport?: AlsImportSummary;
  recordingRefs?: RegisteredMedia[];
};

type OpenOptions = { sessionName: string; sessionPath?: string };

function isFile(filePath: string) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

// Imports a Live set and locates its recordings on disk. An imported set is
// never written back, so the payload's session path is the sibling `.zvd`.
async function buildAlsOpenPayload(
  bytes: Uint8Array,
  options: OpenOptions,
): Promise<SessionOpenPayload> {
  const imported = await importAls(
    bytes,
    options.sessionPath ?? options.sessionName,
    { audioFilename: alsMainAudioPath(options.sessionPath, isFile) },
  );
  const dirs = alsMediaSearchDirs(
    options.sessionPath,
    path.join(homedir(), "Documents"),
  );
  const { session, recordingPaths, summary } = resolveAlsMedia(
    imported,
    createAlsMediaLocator(dirs, isFile),
  );
  const payload = buildSessionOpenPayload(session, {
    sessionName: options.sessionName,
    sessionPath: options.sessionPath && alsSavePath(options.sessionPath),
  });
  return {
    ...payload,
    alsImport: summary,
    recordingRefs: recordingPaths.map(registerMedia),
  };
}

function buildSessionOpenPayload(
  session: ProjectSession,
  options: OpenOptions,
): SessionOpenPayload {
  return {
    session,
    sessionName: options.sessionName,
    sessionPath: options.sessionPath,
    mediaRefs: collectSessionMedia(session),
  };
}

async function openSessionPath(response: ServerResponse, sessionPath: string) {
  const bytes = new Uint8Array(readFileSync(sessionPath));
  const options = {
    sessionName: path.basename(sessionPath),
    sessionPath,
  };
  if (isAlsSession(bytes, sessionPath)) {
    writeJson(response, 200, await buildAlsOpenPayload(bytes, options));
    return;
  }

  const session = JSON.parse(new TextDecoder().decode(bytes)) as ProjectSession;
  writeJson(response, 200, buildSessionOpenPayload(session, options));
}

// POST /api/session/open: opens a session file by its path on disk.
export async function handleSessionOpen(
  request: IncomingMessage,
  response: ServerResponse,
) {
  try {
    const body = (await readJsonBody(request)) as {
      sessionPath?: string;
    };
    const sessionPath = body.sessionPath?.trim();

    if (!sessionPath) {
      writeJson(response, 400, { error: "sessionPath is required" });
      return;
    }

    if (!existsSync(sessionPath)) {
      writeJson(response, 404, {
        error: `Session file not found: ${sessionPath}`,
      });
      return;
    }

    await openSessionPath(response, sessionPath);
  } catch (error) {
    writeError(response, error);
  }
}

type OpenFileBody = {
  sessionName?: string;
  sessionContents?: string;
  sessionBase64?: string;
};

async function openSessionFile(response: ServerResponse, body: OpenFileBody) {
  const sessionContents = body.sessionContents?.trim();
  console.info("[zvid] /api/session/open-file", {
    sessionName: body.sessionName?.trim() || "Session.zvd",
    hasContents: Boolean(sessionContents || body.sessionBase64),
    contentLength: sessionContents?.length ?? body.sessionBase64?.length ?? 0,
  });

  // Live sets are binary, so they arrive base64-encoded.
  if (body.sessionBase64) {
    writeJson(
      response,
      200,
      await buildAlsOpenPayload(
        new Uint8Array(Buffer.from(body.sessionBase64, "base64")),
        { sessionName: body.sessionName?.trim() || "Session.als" },
      ),
    );
    return;
  }

  if (!sessionContents) {
    writeJson(response, 400, {
      error: "sessionContents is required",
    });
    return;
  }

  const session = JSON.parse(sessionContents) as ProjectSession;
  writeJson(
    response,
    200,
    buildSessionOpenPayload(session, {
      sessionName: body.sessionName?.trim() || "Session.zvd",
    }),
  );
}

// POST /api/session/open-file: opens uploaded session contents.
export async function handleSessionOpenFile(
  request: IncomingMessage,
  response: ServerResponse,
) {
  try {
    const body = (await readJsonBody(request)) as OpenFileBody;
    await openSessionFile(response, body);
  } catch (error) {
    writeError(response, error);
  }
}
