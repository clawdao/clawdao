// Sanity test: does node --test discover describe/it in this directory?
import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("sanity", () => {
  it("passes 1", () => {
    assert.strictEqual(1, 1);
  });
  it("passes 2", () => {
    assert.strictEqual("hello", "hello");
  });
});
