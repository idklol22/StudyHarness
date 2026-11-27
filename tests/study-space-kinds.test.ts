/** T127 — the public tile-kind contract (node:test via tsx). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	isTileKind,
	makeTileId,
	TILE_KINDS,
	visibleContextOf,
	type TileKind,
	type TileRef,
} from "../src/core/index.ts";
import {
	registerTileKind,
	registeredTileKinds,
	tileComponent,
} from "../components/study-space/tile-registry.tsx";
import { PlaceholderTile } from "../components/study-space/tiles/placeholder-tile.tsx";

describe("isTileKind / TILE_KINDS", () => {
	it("accepts the five kinds and rejects everything else", () => {
		assert.deepEqual(TILE_KINDS, ["pdf", "slides", "note", "chat", "generated"]);
		for (const kind of TILE_KINDS) assert.equal(isTileKind(kind), true);
		assert.equal(isTileKind("video"), false);
		assert.equal(isTileKind(null), false);
		assert.equal(isTileKind(1), false);
	});
});

describe("makeTileId", () => {
	it("matches tile_<timestamp36>_<6 lowercase chars>", () => {
		assert.match(makeTileId(), /^tile_[0-9a-z]+_[0-9a-z]{6}$/);
	});

	it("uses injected now/rand for an exact, deterministic id", () => {
		// 1_700_000_000_000 in base36 is "loyw3v28"; a constant rand of 0.5
		// selects alphabet index 18 ("i") six times.
		assert.equal(makeTileId({ now: 1_700_000_000_000, rand: () => 0.5 }), "tile_loyw3v28_iiiiii");
		assert.equal(makeTileId({ now: 1_700_000_000_000, rand: () => 0 }), "tile_loyw3v28_000000");
	});
});

describe("visibleContextOf", () => {
	it("maps kind/fileId/title/page, clamps floors, drops non-finite pages, skips unknown ids and dedupes", () => {
		const tiles: TileRef[] = [
			{ id: "a", kind: "pdf", subjectId: "s1", fileId: "f1", title: "Paper", state: { page: 3.7 } },
			{ id: "b", kind: "slides", subjectId: "s1", fileId: "f2", title: "Deck", state: { page: -2 } },
			{ id: "c", kind: "note", subjectId: "s1", title: "Notes", state: { page: Number.NaN } },
			{ id: "n", kind: "pdf", subjectId: "s1", title: "Infinite", state: { page: Number.POSITIVE_INFINITY } },
			{ id: "d", kind: "chat", subjectId: "s1", chatId: "c1", title: "Chat" },
			{ id: "e", kind: "generated", subjectId: "s1", fileId: "f3", title: "Generated", state: null as unknown as Record<string, unknown> },
			{ id: "f", kind: "pdf", subjectId: "s1", title: "Array state", state: [] as unknown as Record<string, unknown> },
			{ id: "g", kind: "pdf", subjectId: "s1", title: "String state", state: "oops" as unknown as Record<string, unknown> },
			{ id: "h", kind: "pdf", subjectId: "s1", fileId: "", title: "No file id" },
		];
		const ids = ["a", "missing", "b", "a", "c", "n", "d", "e", "f", "g", "h"];
		const tilesBefore = JSON.stringify(tiles);
		const idsBefore = JSON.stringify(ids);

		const out = visibleContextOf(tiles, ids);
		assert.deepEqual(out, [
			{ kind: "pdf", fileId: "f1", title: "Paper", page: 3 },
			{ kind: "slides", fileId: "f2", title: "Deck", page: 1 },
			{ kind: "note", title: "Notes" },
			{ kind: "pdf", title: "Infinite" },
			{ kind: "chat", title: "Chat" },
			{ kind: "generated", fileId: "f3", title: "Generated" },
			{ kind: "pdf", title: "Array state" },
			{ kind: "pdf", title: "String state" },
			{ kind: "pdf", title: "No file id" },
		]);
		assert.equal(JSON.stringify(tiles), tilesBefore, "tiles input untouched");
		assert.equal(JSON.stringify(ids), idsBefore, "ids input untouched");
		assert.notEqual(out, ids, "returns a fresh array");
		assert.notEqual(out[0], tiles[0], "returns fresh entries");
	});

	it("returns [] for empty ids and tolerates a missing state", () => {
		assert.deepEqual(visibleContextOf([], ["x"]), []);
		assert.deepEqual(visibleContextOf([{ id: "x", kind: "pdf", subjectId: "s1", title: "X" }], []), []);
	});
});

describe("tile registry", () => {
	it("registers placeholders for all five kinds at module load", () => {
		assert.deepEqual(registeredTileKinds().sort(), [...TILE_KINDS].sort());
		for (const kind of TILE_KINDS) assert.equal(tileComponent(kind), PlaceholderTile);
	});

	it("last registration wins, and an unknown kind throws", () => {
		const Replacement = () => null;
		registerTileKind("pdf", Replacement);
		assert.equal(tileComponent("pdf"), Replacement, "a later renderer replaces the placeholder");
		assert.equal(tileComponent("slides"), PlaceholderTile, "other kinds are unaffected");
		assert.throws(() => registerTileKind("video" as TileKind, Replacement), /Unknown tile kind/);
		// Restore the placeholder so this test file is order-independent with siblings.
		registerTileKind("pdf", PlaceholderTile);
	});
});

describe("placeholder renderer", () => {
	it("renders the kind test id, title and muted hint without its own chrome", () => {
		const tile: TileRef = { id: "t1", kind: "pdf", subjectId: "s1", title: "Lecture 1" };
		const html = renderToStaticMarkup(
			createElement(PlaceholderTile, { tile, focused: false, setState() {}, openTile() {} }),
		);
		assert.match(html, /data-testid="tile-pdf"/);
		assert.match(html, /flex h-full flex-col items-center justify-center gap-2 p-4 text-center/);
		assert.match(html, /text-\[13px\] text-foreground/);
		assert.match(html, /text-\[11px\] text-muted-foreground/);
		assert.match(html, /opens here/);
		assert.match(html, /Lecture 1/);
	});
});

describe("README contract", () => {
	it("documents visibleContext() and registerTileKind", () => {
		const readme = readFileSync(new URL("../components/study-space/README.md", import.meta.url), "utf8");
		assert.match(readme, /visibleContext\(\)/);
		assert.match(readme, /registerTileKind/);
	});
});
