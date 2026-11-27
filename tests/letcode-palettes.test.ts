/**
 * The five LetCode palettes added after Uzumaki (Grove, Cyberpunk, Neon Drive,
 * Game of Life and Cozy Room): name-slug ids, dark scene tuning, a veil that
 * keeps text readable over the brightest scene pixel, and importability.
 * Pure core only — no DOM, no network, no settings records.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BUILTIN_THEMES,
	blendHex,
	contrastRatio,
	parseThemeFile,
	resolveTheme,
	tuneOf,
} from "../src/core/index.ts";

const NEW_PALETTES = [
	{ id: "grove", name: "Grove", scene: "grove" },
	{ id: "cyberpunk", name: "Cyberpunk", scene: "cyber" },
	{ id: "neon-drive", name: "Neon Drive", scene: "drive" },
	{ id: "game-of-life", name: "Game of Life", scene: "life" },
	{ id: "cozy-room", name: "Cozy Room", scene: "room" },
] as const;

describe("the five new LetCode palettes", () => {
	for (const { id, name, scene } of NEW_PALETTES) {
		it(`${id}: resolves by name slug to a dark, glassy scene`, () => {
			const t = resolveTheme(id);
			assert.equal(t.id, id);
			assert.equal(t.name, name);
			assert.equal(t.mode, "dark");
			assert.equal(t.tune?.scene, scene);
			assert.equal(t.tune?.glass, true);
		});

		it(`${id}: text and muted clear the veil over the brightest scene pixel`, () => {
			const t = resolveTheme(id);
			const u = tuneOf(t);
			const veiled = blendHex(t.colors.background, u.scenePeak, u.scrimAlpha);
			const text = contrastRatio(t.colors.text, veiled);
			const muted = contrastRatio(t.colors.textMuted, veiled);
			assert.ok(text >= 7, `${id}: text over scene ${text.toFixed(2)}`);
			assert.ok(muted >= 4.5, `${id}: muted over scene ${muted.toFixed(2)}`);
		});

		it(`${id}: survives the theme-file validator`, () => {
			const parsed = parseThemeFile(resolveTheme(id));
			assert.equal(parsed.ok, true, id);
		});
	}

	it("the built-in catalog has no duplicate ids", () => {
		const ids = BUILTIN_THEMES.map((t) => t.id);
		assert.equal(new Set(ids).size, ids.length);
	});
});
