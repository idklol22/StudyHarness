/**
 * 01-AQD-r1 — chat / library-index audit regressions:
 *  - Unicode queries returned no sections at all (ASCII-only tokenizer);
 *  - " - " inside a file title split the visible-context entry and lost its
 *    fileId;
 *  - malformed JSON to /api/chats and /api/chats/:id/steer was silently
 *    swallowed or escaped as an unhandled 500 instead of a 400.
 * The data-dir seam is set before any config-loading import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-audit-r1-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { buildIndexHeader, parseViewContextEntries, rankSections } = await import("../src/core/library-index.ts");
const { buildContextHeader } = await import("../src/core/study-space/context-header.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const steerRoute = await import("../app/api/chats/[id]/steer/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("01-AQD-r1 — library index audit fixes", () => {
	const index = {
		subjects: [{
			id: "s1", name: "Math", files: [{
				id: "m1", subjectId: "s1", title: "周期函数", pages: 10, summary: "periodic functions",
				outline: [{ heading: "周期性", pages: { from: 1, to: 4 } }],
			}, {
				id: "m2", subjectId: "s1", title: "Econ - Game Theory", pages: 8, summary: "markets",
				outline: [{ heading: "Nash", pages: { from: 1, to: 3 } }],
			}],
		}],
	};

	it("ranks sections for CJK and accented queries", () => {
		assert.equal(rankSections(index as never, "周期函数")[0]?.fileId, "m1");
		assert.equal(rankSections(index as never, "周期性")[0]?.fileId, "m1");
	});

	it("keeps a title containing ' - ' as one visible-context entry with its fileId", () => {
		const header = buildContextHeader([{ kind: "pdf", title: "Econ - Game Theory", fileId: "m2", page: 3 }]);
		const entries = parseViewContextEntries(header, index as never);
		assert.equal(entries.length, 1, `one entry, got ${JSON.stringify(entries)}`);
		assert.equal(entries[0]?.title, "Econ - Game Theory");
		assert.equal(entries[0]?.fileId, "m2");
		assert.match(buildIndexHeader(index as never, entries, "Nash"), /m2/);
	});
});

describe("01-AQD-r1 — chat route input validation", () => {
	it("POST /api/chats rejects malformed JSON instead of creating an Untitled session", async () => {
		const response = await chatsRoute.POST(new Request("http://test/api/chats", {
			method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
		}));
		assert.equal(response.status, 400);
		assert.match((await response.json() as { error: string }).error, /Invalid JSON/);
	});

	it("POST /api/chats/:id/steer rejects malformed JSON with 400, not a 500", async () => {
		const created = await chatsRoute.POST(new Request("http://test/api/chats", {
			method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "steer body test" }),
		}));
		assert.equal(created.status, 200);
		const { id } = await created.json() as { id: string };
		const response = await steerRoute.POST(
			new Request(`http://test/api/chats/${id}/steer`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
			}),
			{ params: Promise.resolve({ id }) },
		);
		assert.equal(response.status, 400);
		assert.match((await response.json() as { error: string }).error, /input must be an object/);
	});
});
