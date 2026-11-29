/** Saved graph view settings must land inside their own slider ranges, even
 *  when a hand-edited or older payload carries out-of-bounds numbers. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const globals = globalThis as Record<string, unknown>;
let saved: string | null = null;

before(() => {
	globals.window = { devicePixelRatio: 1 };
	globals.localStorage = {
		getItem: () => saved,
		setItem: (_key: string, value: string) => { saved = value; },
	};
});

after(() => { delete globals.window; delete globals.localStorage; });

const { readTuning, saveTuning, TUNING_KEY } = await import("../components/study/graph-tuning-panel.tsx");

describe("readTuning bounds", () => {
	it("clamps out-of-range saved slider values to the panel's own ranges", () => {
		saved = JSON.stringify({ edgeLength: 99, saturation: -4, friction: 12, labels: 0, gravity: Number.NaN });
		const tuning = readTuning();
		assert.equal(tuning.edgeLength, 2.5);
		assert.equal(tuning.saturation, 0);
		assert.equal(tuning.friction, 0.95);
		assert.equal(tuning.labels, 0.3);
		assert.ok(Number.isFinite(tuning.gravity));
	});

	it("keeps in-range values and boolean flags, and round-trips a saved tuning", () => {
		saved = JSON.stringify({ edgeLength: 1.2, glow: 0.4, subjectNames: false, rotate: true, pixelRatio: 9 });
		const tuning = readTuning();
		assert.equal(tuning.edgeLength, 1.2);
		assert.equal(tuning.glow, 0.4);
		assert.equal(tuning.subjectNames, false);
		assert.equal(tuning.rotate, true);
		saveTuning(tuning);
		assert.ok(saved && JSON.parse(saved).edgeLength === 1.2);
		assert.equal(TUNING_KEY, "lh.knowledge.tuning.v1");
	});

	it("falls back to defaults when storage holds junk", () => {
		saved = "not json";
		const tuning = readTuning();
		assert.ok(Number.isFinite(tuning.edgeLength));
		assert.ok(Number.isFinite(tuning.pixelRatio));
	});
});
