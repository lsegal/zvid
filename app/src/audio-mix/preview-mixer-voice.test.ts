/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DecodedClipVoice } from "./preview-buffer-voice.ts";
import type { MixVoice } from "./preview-mixer-chains.ts";
import { pauseVoice, voiceOutdated } from "./preview-mixer-voice.ts";
import type { Player } from "./preview-player.ts";

function fakePlayer(video: boolean, paused: boolean) {
  const calls: string[] = [];
  const element = {
    paused,
    pause() {
      calls.push("pause");
      this.paused = true;
    },
  };
  const player = {
    element,
    source: {},
    video,
    seekStartedAt: null,
    stalls: false,
  } as unknown as Player;
  return { player, calls };
}

function fakeDecoded() {
  const calls: string[] = [];
  const decoded = {
    stop() {
      calls.push("stop");
    },
  } as unknown as DecodedClipVoice;
  return { decoded, calls };
}

function voice(fields: Partial<MixVoice>): MixVoice {
  return {
    url: "blob:clip",
    player: null,
    decoded: null,
    gain: {} as GainNode,
    chain: null,
    retireAt: null,
    ...fields,
  };
}

describe("voiceOutdated", () => {
  it("is outdated when the clip's media URL changed", () => {
    assert.equal(
      voiceOutdated(voice({}), {
        url: "blob:other",
        video: false,
        decoded: false,
      }),
      true,
    );
  });

  it("is outdated when an element voice switches between <audio> and <video>", () => {
    const { player } = fakePlayer(false, true);
    const v = voice({ player });
    assert.equal(
      voiceOutdated(v, { url: "blob:clip", video: true, decoded: false }),
      true,
    );
    assert.equal(
      voiceOutdated(v, { url: "blob:clip", video: false, decoded: false }),
      false,
    );
  });

  it("ignores the element kind when the voice has no player", () => {
    const { decoded } = fakeDecoded();
    const v = voice({ decoded });
    assert.equal(
      voiceOutdated(v, { url: "blob:clip", video: true, decoded: true }),
      false,
    );
  });

  it("is outdated when decoding changed", () => {
    const { player } = fakePlayer(true, true);
    assert.equal(
      voiceOutdated(voice({ player }), {
        url: "blob:clip",
        video: true,
        decoded: true,
      }),
      true,
    );
    const { decoded } = fakeDecoded();
    assert.equal(
      voiceOutdated(voice({ decoded }), {
        url: "blob:clip",
        video: false,
        decoded: false,
      }),
      true,
    );
  });
});

describe("pauseVoice", () => {
  it("pauses a playing element", () => {
    const { player, calls } = fakePlayer(false, false);
    pauseVoice(voice({ player }));
    assert.deepEqual(calls, ["pause"]);
    assert.equal(player.element.paused, true);
  });

  it("leaves an already paused element alone", () => {
    const { player, calls } = fakePlayer(false, true);
    pauseVoice(voice({ player }));
    assert.deepEqual(calls, []);
  });

  it("stops a decoded voice", () => {
    const { decoded, calls } = fakeDecoded();
    pauseVoice(voice({ decoded }));
    assert.deepEqual(calls, ["stop"]);
  });

  it("does nothing for a voice with neither element nor buffer", () => {
    assert.doesNotThrow(() => pauseVoice(voice({})));
  });
});
