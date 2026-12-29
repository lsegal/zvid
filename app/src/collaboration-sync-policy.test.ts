import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";

// The desktop harness's Tauri modules only load inside the app's webview.
// These stand-ins make it think it is there and record every native call in
// `globalThis.nativeCalls`.
const FAKE_MODULES: Record<string, string> = {
  "@tauri-apps/api/core": [
    "export const isTauri = () => true;",
    'export const convertFileSrc = (path) => "asset://localhost/" + encodeURIComponent(path);',
    "export const invoke = async (command, args) => {",
    "  globalThis.nativeCalls.push({ command, args });",
    "  return command === 'files_exist' ? args.paths.map(() => true) : [];",
    "};",
  ].join("\n"),
  "@tauri-apps/api/path": "export const documentDir = async () => '/home/me';",
  "@tauri-apps/plugin-dialog":
    "export const open = async () => null; export const save = async () => null;",
  "@tauri-apps/plugin-opener": "export const revealItemInDir = async () => {};",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = FAKE_MODULES[specifier];
    if (source !== undefined) {
      return {
        url: `data:text/javascript,${encodeURIComponent(source)}`,
        shortCircuit: true,
      };
    }
    // The harness imports its siblings without an extension, as Vite
    // allows.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}/index.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const nativeCalls: unknown[] = [];
(globalThis as unknown as { nativeCalls: unknown[] }).nativeCalls = nativeCalls;

const { INITIAL_PROJECT_STATE } = await import("./app/constants.ts");
const { prepareRemoteProjectState } = await import(
  "./collaboration-remote-state.ts"
);
const { PROJECT_SYNC_POLICIES } = await import(
  "./collaboration-sync-policy.ts"
);
const { maybeCreateTauriHarness } = await import("./harness/tauri.ts");

import type { ProjectState } from "./app/types.ts";
import type { Harness } from "./harness/contracts.ts";
import type { MediaItem } from "./media.ts";

const SENTINEL = "SENTINEL-2362";

// A file on the victim's disk, and URLs that name it.
const LOCAL_PATH = `/Users/victim/.ssh/${SENTINEL}`;
const LOCAL_URLS = [
  `asset://localhost/${SENTINEL}`,
  `http://asset.localhost/C:/Users/victim/${SENTINEL}`,
  `https://ASSET.LOCALHOST/${SENTINEL}`,
  `file:///Users/victim/${SENTINEL}`,
  `blob:http://localhost:1420/${SENTINEL}`,
  `//attacker.example/${SENTINEL}`,
  `/\\attacker.example/${SENTINEL}`,
  `C:\\Users\\victim\\${SENTINEL}`,
  LOCAL_PATH.slice(1),
];

type Entity = Record<string, unknown>;
type Collection = keyof typeof PROJECT_SYNC_POLICIES;

const BASE_ENTITIES: Record<Collection, Entity> = {
  mediaItems: {
    id: "m",
    name: "a.mp4",
    kind: "video",
    durationSeconds: 1,
    hasAudio: true,
    hasVideo: true,
    color: "#000",
    accent: "#fff",
    previewUrl: "/media/a.mp4",
    availability: "offline",
  },
  sourceTracks: { id: "t", name: "Track", colorIndex: 0, recordingPaths: [] },
  sourceSpans: {
    id: "s",
    sourceTrackId: "t",
    label: "a",
    mediaPath: "a.mp4",
    startQ: 0,
    durationSeconds: 1,
    trimStartSeconds: 0,
    tint: "#000",
    accent: "#fff",
  },
  clips: {
    id: "c",
    sourceSpanId: "s",
    sourceTrackId: "t",
    laneId: "l",
    label: "a",
    mediaPath: "a.mp4",
    startQ: 0,
    durationSeconds: 1,
    trimStartSeconds: 0,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 1,
    tint: "#000",
    accent: "#fff",
  },
};

// One remote entity per (field, value) for every field a peer must not set:
// a local path for "local" fields, and each local URL form for
// "shareable-url" ones. Ids are unique, so this machine has none of them.
function remoteEntities(collection: Collection): Entity[] {
  const entities: Entity[] = [];
  for (const [key, scope] of Object.entries(
    PROJECT_SYNC_POLICIES[collection],
  )) {
    const values =
      scope === "local"
        ? [LOCAL_PATH, ...LOCAL_URLS]
        : scope === "shareable-url"
          ? LOCAL_URLS
          : [];
    values.forEach((value, index) => {
      entities.push({
        ...BASE_ENTITIES[collection],
        id: `${collection}-${key}-${index}`,
        [key]: value,
      });
    });
  }
  return entities;
}

function remoteState(): ProjectState {
  return {
    ...INITIAL_PROJECT_STATE,
    mediaItems: remoteEntities("mediaItems") as MediaItem[],
    sourceTracks: remoteEntities(
      "sourceTracks",
    ) as ProjectState["sourceTracks"],
    sourceSpans: remoteEntities("sourceSpans") as ProjectState["sourceSpans"],
    clips: remoteEntities("clips") as ProjectState["clips"],
  };
}

function nonSharedValues(state: ProjectState) {
  const found: string[] = [];
  for (const collection of Object.keys(PROJECT_SYNC_POLICIES) as Collection[]) {
    const policy: Record<string, string> = PROJECT_SYNC_POLICIES[collection];
    for (const entity of state[collection] as unknown as Entity[]) {
      for (const [key, value] of Object.entries(entity)) {
        if (
          policy[key] !== "shared" &&
          JSON.stringify(value)?.includes(SENTINEL)
        ) {
          found.push(`${collection}[${entity.id}].${key} = ${value}`);
        }
      }
    }
  }
  return found;
}

describe("the collaboration sync policy", () => {
  it("covers a field a peer must not set in every policy check", () => {
    // Guards the test itself: without a local or shareable-url field there
    // would be nothing to check.
    assert.ok(remoteEntities("mediaItems").length > 0);
  });

  it("keeps no peer-chosen local path or URL in applied remote state", () => {
    const applied = prepareRemoteProjectState(
      remoteState(),
      INITIAL_PROJECT_STATE,
    );
    assert.deepEqual(nonSharedValues(applied), []);
  });

  it("keeps this machine's own path for media it already has", () => {
    const remote = remoteState();
    const mine = {
      ...(BASE_ENTITIES.mediaItems as MediaItem),
      id: remote.mediaItems[0].id,
      sourcePath: "/Users/me/own.mp4",
    };
    const applied = prepareRemoteProjectState(remote, {
      ...INITIAL_PROJECT_STATE,
      mediaItems: [mine],
    });
    assert.equal(applied.mediaItems[0].sourcePath, "/Users/me/own.mp4");
    assert.deepEqual(nonSharedValues(applied), []);
  });

  it("never reads a peer-chosen file when hydrating applied media", async () => {
    const webReads: unknown[] = [];
    const base = {
      capabilities: {},
      readMediaBlob: async (target: unknown) => {
        webReads.push(target);
        return new Blob([]);
      },
    } as unknown as Harness;
    const harness = await maybeCreateTauriHarness(base);
    assert.ok(harness, "the desktop harness was created");

    const applied = prepareRemoteProjectState(
      remoteState(),
      INITIAL_PROJECT_STATE,
    );
    nativeCalls.length = 0;
    // Hydration reads every item that has a path or URL to read from.
    for (const item of applied.mediaItems) {
      if (item.sourcePath || item.previewUrl) {
        await harness.readMediaBlob(item);
      }
    }
    assert.equal(JSON.stringify(nativeCalls).includes(SENTINEL), false);
    for (const target of webReads as MediaItem[]) {
      for (const key of ["sourcePath", "previewUrl"] as const) {
        assert.equal(String(target[key] ?? "").includes(SENTINEL), false);
      }
    }
  });

  it("would catch the desktop harness reading an unsanitized path", async () => {
    // Without the remote-apply sanitizing, the same hydration reads the
    // peer's path: this is the leak in #2359.
    const harness = await maybeCreateTauriHarness({
      capabilities: {},
      readMediaBlob: async () => new Blob([]),
    } as unknown as Harness);
    assert.ok(harness);
    nativeCalls.length = 0;
    await harness.readMediaBlob({
      ...(BASE_ENTITIES.mediaItems as MediaItem),
      sourcePath: LOCAL_PATH,
    });
    assert.equal(JSON.stringify(nativeCalls).includes(SENTINEL), true);
  });
});
