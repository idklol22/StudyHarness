/**
 * T120: the five LetCode scene backdrops. Pure config, factories and kit only —
 * no DOM, no network, no renderer. Importing any painter must be side-effect
 * free (the browser canvas is only touched once a painter is actually built).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { EXTRA_SCENES, isExtraScene, SCENE_CONFIG, resolveTheme, tuneOf } from "../src/core/index.ts";
import { bayer, mixRgb, seeded, sm } from "../components/theme-scenes/kit.ts";

const NEW_PALETTES = [
	{ id: "grove", scene: "grove", factory: "makeGrovePainter" },
	{ id: "cyberpunk", scene: "cyber", factory: "makeCyberPainter" },
	{ id: "neon-drive", scene: "drive", factory: "makeDrivePainter" },
	{ id: "game-of-life", scene: "life", factory: "makeLifePainter" },
	{ id: "cozy-room", scene: "room", factory: "makeRoomPainter" },
] as const;

describe("extra scene config", () => {
	it("has exactly the five ported scenes, with the specified numbers", () => {
		assert.deepEqual(Object.keys(SCENE_CONFIG).sort(), ["cyber", "drive", "grove", "life", "room"]);
		assert.deepEqual(EXTRA_SCENES, ["grove", "cyber", "drive", "life", "room"]);
		assert.deepEqual(SCENE_CONFIG, {
			grove: { scale: 4, frameGapMs: 80, pixel: true, opaque: true },
			cyber: { scale: 4, frameGapMs: 66, pixel: true, opaque: true },
			drive: { scale: 5, frameGapMs: 66, pixel: true, opaque: true },
			life: { scale: 5, frameGapMs: 170, pixel: true, opaque: true },
			room: { scale: 1, frameGapMs: 100, pixel: false, opaque: true },
		});
	});

	it("keeps resolution and frame gap in the safe band with boolean flags", () => {
		for (const id of EXTRA_SCENES) {
			const c = SCENE_CONFIG[id];
			assert.ok(c.scale >= 1 && c.scale <= 6, `${id}: scale ${c.scale}`);
			assert.ok(c.frameGapMs >= 33, `${id}: gap ${c.frameGapMs} (<=30 fps)`);
			assert.equal(typeof c.pixel, "boolean", `${id}: pixel`);
			assert.equal(typeof c.opaque, "boolean", `${id}: opaque`);
		}
	});

	it("recognises only the five extra ids", () => {
		for (const id of EXTRA_SCENES) assert.equal(isExtraScene(id), true, id);
		for (const id of ["none", "dust", "smoke", "clouds", "swirl", "Grove", ""]) {
			assert.equal(isExtraScene(id), false, id);
		}
	});
});

describe("painter modules", () => {
	for (const { scene, factory } of NEW_PALETTES) {
		it(`${scene}: exports ${factory} and imports without a DOM`, async () => {
			assert.equal(typeof globalThis.document, "undefined", "no document in this test process");
			assert.equal(typeof globalThis.window, "undefined", "no window in this test process");
			const path = new URL(`../components/theme-scenes/${scene}.ts`, import.meta.url);
			assert.equal(fs.existsSync(path), true, `${scene}.ts exists`);
			const mod = await import(path.href);
			assert.equal(typeof mod[factory], "function", `${factory} is exported`);
			// Importing never reached for a canvas — only the factory uses document.
			assert.equal(typeof globalThis.document, "undefined", `${scene}: no DOM access on import`);
		});
	}
});

describe("the pure kit", () => {
	it("seeded is deterministic", () => {
		const a = seeded(41), b = seeded(41);
		const first = Array.from({ length: 10 }, () => a());
		assert.deepEqual(first, Array.from({ length: 10 }, () => b()));
		assert.ok(first.every((v) => v >= 0 && v < 1));
		assert.notDeepEqual(first, Array.from({ length: 10 }, () => seeded(42)()));
	});

	it("bayer and sm stay in range", () => {
		for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
			const v = bayer(x, y);
			assert.ok(v >= 0 && v < 1, `bayer(${x},${y}) = ${v}`);
		}
		for (const t of [-10, -0.5, 0, 0.25, 0.5, 1, 2, 100]) {
			const v = sm(t);
			assert.ok(v >= 0 && v <= 1, `sm(${t}) = ${v}`);
		}
		assert.equal(sm(0), 0);
		assert.equal(sm(1), 1);
	});

	it("mixRgb endpoints are the two tokens", () => {
		const bg = [3, 7, 20] as const, ink = [214, 232, 255] as const;
		assert.deepEqual(mixRgb(bg, ink, 0), bg);
		assert.deepEqual(mixRgb(bg, ink, 1), ink);
		const mid = mixRgb(bg, ink, 0.5);
		assert.ok(mid[0] > bg[0] && mid[0] < ink[0], "midpoint interpolates");
	});
});

describe("the five palettes select these scenes", () => {
	for (const { id, scene } of NEW_PALETTES) {
		it(`${id}: tune.scene is a configured scene and glass is on`, () => {
			const t = tuneOf(resolveTheme(id));
			assert.equal(isExtraScene(t.scene), true, `${id} scene ${t.scene}`);
			assert.equal(t.scene, scene);
			assert.equal(t.glass, true, `${id} glass`);
		});
	}
});
