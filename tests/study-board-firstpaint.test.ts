/** QC-r1: the Board tab paints cached cards (or the honest topic-only board)
 *  on its first frame — never a three-box skeleton. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("QC-r1 subject board first paint", () => {
	it("seeds from the shared card snapshot and renders no skeleton", () => {
		const board = source("../components/study/subject-board.tsx");
		assert.match(board, /useSnapshot<CardsData>\(cacheKey\)/);
		assert.match(board, /keyedSnapshot\(fetched, cacheKey, cached\)/);
		assert.doesNotMatch(board, /cards === null \?/);
		assert.doesNotMatch(board, /\[0, 1, 2\]\.map/);
	});
});
