import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BoundedCache } from "./clip-span.ts";

describe("BoundedCache", () => {
  it("forgets a deleted value and its size", () => {
    const cache = new BoundedCache<string>(10);
    cache.set("a", "first", 6);
    cache.delete("a");
    assert.equal(cache.get("a"), undefined);

    // Had the deleted size still counted, this would push out "b".
    cache.set("b", "second", 6);
    cache.set("c", "third", 4);
    assert.equal(cache.get("b"), "second");
    assert.equal(cache.get("c"), "third");
  });

  it("ignores deleting a key it never held", () => {
    const cache = new BoundedCache<string>(10);
    cache.set("a", "first", 10);
    cache.delete("missing");
    assert.equal(cache.get("a"), "first");
  });

  it("counts a replaced value's size once", () => {
    const cache = new BoundedCache<string>(10);
    cache.set("a", "old", 5);
    cache.set("b", "other", 5);
    cache.set("a", "new", 5);
    assert.equal(cache.get("a"), "new");
    assert.equal(cache.get("b"), "other");
  });

  it("drops the least recently used value once over its size", () => {
    const cache = new BoundedCache<string>(10);
    cache.set("a", "first", 5);
    cache.set("b", "second", 5);
    cache.get("a");
    cache.set("c", "third", 5);
    assert.equal(cache.get("b"), undefined);
    assert.equal(cache.get("a"), "first");
    assert.equal(cache.get("c"), "third");
  });
});
