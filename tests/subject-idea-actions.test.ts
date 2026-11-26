/** T80 — the pure text/placement seam behind the subject map's source overlay. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { firstPage, ideaAction } from "../src/core/study/idea-actions.ts";
import type { MapIdea } from "../src/core/study/map.ts";

const file = (pages?: string) => ({
	materialId: "mat_smalltables",
	label: "vm-smalltables.pdf",
	...(pages ? { pages } : {}),
	href: "/subjects/sub_os/top_topics",
});
const idea = (files: MapIdea["files"], name = "Small tables"): Pick<MapIdea, "name" | "files"> => ({ name, files });

describe("firstPage", () => {
	it("takes the first integer in ranges, lists and decorated page text", () => {
		assert.equal(firstPage("5-11"), 5);
		assert.equal(firstPage("9, 12"), 9);
		assert.equal(firstPage("pp. 5–11"), 5);
		assert.equal(firstPage("pp. 12-20"), 12);
	});

	it("ignores empty, non-numeric and sub-1 values", () => {
		assert.equal(firstPage(undefined), undefined);
		assert.equal(firstPage(""), undefined);
		assert.equal(firstPage("pages unknown"), undefined);
		assert.equal(firstPage("0-3"), 3);
		assert.equal(firstPage("0"), undefined);
		assert.equal(firstPage("0, nope"), undefined);
	});
});

describe("ideaAction", () => {
	it("builds the source line, open label and prompt with the page range", () => {
		const action = ideaAction({ idea: idea([file("5-11")]), topic: { id: "top_tables" } });
		assert.equal(action.from, "From vm-smalltables.pdf, pp. 5-11");
		assert.equal(action.materialId, "mat_smalltables");
		assert.equal(action.pages, "5-11");
		assert.equal(action.firstPage, 5);
		assert.equal(action.openLabel, "Open vm-smalltables.pdf at p. 5");
		assert.equal(action.prompt, "Tell me about “Small tables” from vm-smalltables.pdf (pp. 5-11).");
		assert.deepEqual(action.topicIds, ["top_tables"]);
	});

	it("opens a file without a page range without inventing a page", () => {
		const action = ideaAction({ idea: idea([file()]), topic: { id: "top_tables" } });
		assert.equal(action.from, "From vm-smalltables.pdf");
		assert.equal(action.openLabel, "Open vm-smalltables.pdf");
		assert.equal(action.pages, undefined);
		assert.equal(action.firstPage, undefined);
		assert.equal(action.prompt, "Tell me about “Small tables” from vm-smalltables.pdf.");
	});

	it("uses the map's first linked file when several are attached", () => {
		const action = ideaAction({ idea: idea([file("3-4"), { ...file(), materialId: "mat_other", label: "other.pdf" }]) });
		assert.equal(action.materialId, "mat_smalltables");
		assert.equal(action.from, "From vm-smalltables.pdf, pp. 3-4");
		assert.equal(action.openLabel, "Open vm-smalltables.pdf at p. 3");
	});

	it("falls back to a chat with no file, highlight, open label or topic", () => {
		const action = ideaAction({ idea: idea([]) });
		assert.equal(action.from, "From a chat");
		assert.equal(action.openLabel, "");
		assert.equal(action.prompt, "Tell me about “Small tables”.");
		assert.equal(action.materialId, undefined);
		assert.equal(action.pages, undefined);
		assert.equal(action.firstPage, undefined);
		assert.deepEqual(action.topicIds, []);
	});

	it("a subject-wide idea has no topic id", () => {
		const action = ideaAction({ idea: idea([file("7")]) });
		assert.deepEqual(action.topicIds, []);
		assert.equal(action.firstPage, 7);
	});
});
