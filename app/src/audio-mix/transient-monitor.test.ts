import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  receiveTransientReport,
  subscribeWatchedTransients,
  transientHit,
  transientLevel,
  watchedTransients,
  watchTransient,
} from "./transient-monitor.ts";

// The monitor keeps module-level state, so each test watches its own ids
// and stops watching them before it ends.
function countNotifications() {
  let count = 0;
  const unsubscribe = subscribeWatchedTransients(() => {
    count++;
  });
  return {
    get count() {
      return count;
    },
    unsubscribe,
  };
}

describe("transient monitor", () => {
  it("reports 0 for a stage before its first report", () => {
    assert.equal(transientLevel("unreported"), 0);
    assert.equal(transientHit("unreported"), 0);
  });

  it("notifies only when a stage gains its first watcher or loses its last", () => {
    const notifications = countNotifications();
    const stopFirst = watchTransient("shared");
    assert.equal(notifications.count, 1);
    assert.deepEqual(watchedTransients(), ["shared"]);

    const stopSecond = watchTransient("shared");
    assert.equal(notifications.count, 1);

    stopFirst();
    assert.equal(notifications.count, 1);
    assert.deepEqual(watchedTransients(), ["shared"]);

    stopSecond();
    assert.equal(notifications.count, 2);
    assert.deepEqual(watchedTransients(), []);
    notifications.unsubscribe();
  });

  it("keeps a stage's levels while another watcher remains", () => {
    const stopFirst = watchTransient("kept");
    const stopSecond = watchTransient("kept");
    receiveTransientReport({
      type: "transients",
      levels: [["kept", 0.5, 7]],
    });

    stopFirst();
    assert.equal(transientLevel("kept"), 0.5);
    assert.equal(transientHit("kept"), 7);

    stopSecond();
    assert.equal(transientLevel("kept"), 0);
    assert.equal(transientHit("kept"), 0);
  });

  it("ignores repeated calls to the same stop function", () => {
    const notifications = countNotifications();
    const stopFirst = watchTransient("repeat");
    const stopSecond = watchTransient("repeat");

    stopFirst();
    stopFirst();
    assert.deepEqual(watchedTransients(), ["repeat"]);
    assert.equal(notifications.count, 1);

    stopSecond();
    stopSecond();
    assert.deepEqual(watchedTransients(), []);
    assert.equal(notifications.count, 2);
    notifications.unsubscribe();
  });

  it("records reports only for watched stages and defaults the hit to 0", () => {
    const stop = watchTransient("watched");
    receiveTransientReport({
      type: "transients",
      levels: [
        ["watched", 0.25],
        ["unwatched", 0.75, 3],
      ],
    });
    assert.equal(transientLevel("watched"), 0.25);
    assert.equal(transientHit("watched"), 0);
    assert.equal(transientLevel("unwatched"), 0);
    assert.equal(transientHit("unwatched"), 0);

    receiveTransientReport({
      type: "transients",
      levels: [["watched", 0.9, 12]],
    });
    assert.equal(transientLevel("watched"), 0.9);
    assert.equal(transientHit("watched"), 12);
    stop();
  });

  it("stops notifying a listener once it unsubscribes", () => {
    const notifications = countNotifications();
    notifications.unsubscribe();
    const stop = watchTransient("silent");
    stop();
    assert.equal(notifications.count, 0);
  });
});
