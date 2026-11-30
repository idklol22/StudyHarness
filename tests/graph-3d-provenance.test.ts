import assert from "node:assert/strict";
import { test } from "node:test";
import { provenanceDim } from "../components/graph-3d-layout.ts";

test("provenanceDim dims reference-only most, mixed slightly, core not at all", () => {
	assert.equal(provenanceDim(undefined), 1);
	assert.equal(provenanceDim("mixed"), 0.85);
	assert.equal(provenanceDim("reference-only"), 0.5);
	assert.equal(provenanceDim("reference-only", true), 0.6);
	assert.ok(provenanceDim("mixed", true) <= 1);
});
