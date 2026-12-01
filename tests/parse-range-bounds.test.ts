import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRange } from "../src/core/study/material-memory.ts";

test("a huge page range is clamped without iterating to the bound", () => {
	assert.deepEqual(parseRange("0-99999999999999", 3), [1, 2, 3]);
	assert.deepEqual(parseRange("5-2, 9", 6), [2, 3, 4, 5]);
});
