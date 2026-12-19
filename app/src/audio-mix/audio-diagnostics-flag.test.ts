// The app's diagnostics turn on at load with `?debugAudio=1`. Node runs
// each test file in its own process, so this file can set the page
// location before the module first loads.
import assert from "node:assert/strict";
import { it } from "node:test";

it("enables and exposes the app's diagnostics with ?debugAudio=1", async () => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { search: "?debugAudio=1" },
  });
  const { AudioDiagnostics, audioDiagnostics } = await import(
    "./audio-diagnostics.ts"
  );
  assert.ok(audioDiagnostics instanceof AudioDiagnostics);
  assert.equal(audioDiagnostics.enabled, true);
  assert.equal(
    (globalThis as { zvidAudioDiagnostics?: unknown }).zvidAudioDiagnostics,
    audioDiagnostics,
  );
});
