import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../../app/constants.ts";
import { patchProjectState } from "../../app/session-project.ts";
import type { ProjectState } from "../../app/types.ts";
import { ControlFailure, type ControlHost } from "../types.ts";
import { layerCommands } from "./layers.ts";

function command(name: string) {
  const found = layerCommands.find((entry) => entry.name === name);
  assert.ok(found, `missing command ${name}`);
  return found;
}

const THREE_LAYERS = patchProjectState(INITIAL_PROJECT_STATE, {
  lanes: [
    { id: "1", name: "Layer 1", colorIndex: -1 },
    { id: "2", name: "Layer 2", colorIndex: -1 },
    { id: "3", name: "Layer 3", colorIndex: -1 },
  ],
});

// Only the host methods the layer commands call; everything else throws.
function fakeHost(initial: ProjectState = INITIAL_PROJECT_STATE) {
  let project = initial;
  const labels: string[] = [];
  const host = {
    getProject: () => project,
    commit(label: string, updater: (current: ProjectState) => ProjectState) {
      labels.push(label);
      project = updater(project);
    },
  };
  return {
    host: new Proxy(host, {
      get(target, key) {
        if (key in target) {
          return target[key as keyof typeof target];
        }
        throw new Error(`unexpected host call: ${String(key)}`);
      },
    }) as unknown as ControlHost,
    labels,
    project: () => project,
  };
}

function laneIds(project: ProjectState) {
  return project.lanes.map((lane) => lane.id);
}

async function rejectsWith(run: () => unknown, code: string, message: RegExp) {
  await assert.rejects(
    async () => run(),
    (error: unknown) => {
      assert.ok(error instanceof ControlFailure);
      assert.equal(error.code, code);
      assert.match(error.message, message);
      return true;
    },
  );
}

describe("add_layer", () => {
  const addLayer = command("add_layer");

  it("adds a named layer at the given index", async () => {
    const fake = fakeHost(THREE_LAYERS);
    const result = (await addLayer.run(fake.host, {
      name: "  Titles  ",
      index: 1,
    })) as { id: string };
    assert.equal(fake.labels[0], "Create Titles");
    assert.deepEqual(result, {
      id: result.id,
      name: "Titles",
      index: 1,
      hidden: false,
      fxEnabled: true,
    });
    assert.equal(laneIds(fake.project())[1], result.id);
  });

  it("adds an auto-named layer at the bottom when name and index are omitted or out of range", async () => {
    const fake = fakeHost();
    const first = (await addLayer.run(fake.host, {})) as {
      name: string;
      index: number;
    };
    assert.equal(first.index, 1);
    assert.notEqual(first.name, "Layer 1");
    const second = (await addLayer.run(fake.host, { index: 99 })) as {
      index: number;
    };
    assert.equal(second.index, 2);
    assert.equal(fake.project().lanes.length, 3);
  });
});

describe("update_layer", () => {
  const updateLayer = command("update_layer");

  it("renames, hides, disables effects and moves a layer in one change", async () => {
    const fake = fakeHost(THREE_LAYERS);
    const result = await updateLayer.run(fake.host, {
      layerId: "1",
      name: "Background",
      hidden: true,
      fxEnabled: false,
      index: 2,
    });
    assert.deepEqual(fake.labels, ["Change Layer 1"]);
    assert.deepEqual(result, {
      id: "1",
      name: "Background",
      index: 2,
      hidden: true,
      fxEnabled: false,
    });
    assert.deepEqual(laneIds(fake.project()), ["2", "3", "1"]);
  });

  it("shows a hidden layer and turns its effects back on", async () => {
    const hidden = patchProjectState(THREE_LAYERS, {
      lanes: THREE_LAYERS.lanes.map((lane) =>
        lane.id === "2" ? { ...lane, hidden: true, fxEnabled: false } : lane,
      ),
    });
    const fake = fakeHost(hidden);
    const result = await updateLayer.run(fake.host, {
      layerId: "2",
      hidden: false,
      fxEnabled: true,
    });
    assert.deepEqual(result, {
      id: "2",
      name: "Layer 2",
      index: 1,
      hidden: false,
      fxEnabled: true,
    });
  });

  it("leaves the layer unchanged when only the id is given", async () => {
    const fake = fakeHost(THREE_LAYERS);
    const before = fake.project();
    const result = await updateLayer.run(fake.host, { layerId: "3" });
    assert.equal(fake.project(), before);
    assert.deepEqual(result, {
      id: "3",
      name: "Layer 3",
      index: 2,
      hidden: false,
      fxEnabled: true,
    });
  });

  it("fails for an unknown layer without committing", async () => {
    const fake = fakeHost(THREE_LAYERS);
    await rejectsWith(
      () => updateLayer.run(fake.host, { layerId: "missing", name: "X" }),
      "not_found",
      /No layer has id "missing"/,
    );
    assert.deepEqual(fake.labels, []);
  });
});

describe("delete_layer", () => {
  const deleteLayer = command("delete_layer");

  it("deletes a layer", async () => {
    const fake = fakeHost(THREE_LAYERS);
    const result = await deleteLayer.run(fake.host, { layerId: "2" });
    assert.deepEqual(result, { deleted: "2" });
    assert.deepEqual(fake.labels, ["Delete Layer 2"]);
    assert.deepEqual(laneIds(fake.project()), ["1", "3"]);
  });

  it("keeps the last layer", async () => {
    const fake = fakeHost();
    await rejectsWith(
      () => deleteLayer.run(fake.host, { layerId: "1" }),
      "unavailable",
      /at least one layer/,
    );
    assert.deepEqual(fake.labels, []);
  });

  it("fails for an unknown layer", async () => {
    const fake = fakeHost(THREE_LAYERS);
    await rejectsWith(
      () => deleteLayer.run(fake.host, { layerId: "9" }),
      "not_found",
      /No layer has id "9"/,
    );
  });
});
