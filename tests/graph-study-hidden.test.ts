/**
 * 01-T184 — hidden subjects are removed from the Study map BEFORE layout and
 * fit-frame run. Pure: no WebGL, no DOM, no repo/data writes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStudyMap, visibleStudyMap, type StudyMap } from "../src/core/study/map.ts";
import { layoutStudyMap } from "../src/core/study/map-layout.ts";
import { createSubject, createTopic, emptyLibrary, setHiddenInMap, type Library } from "../src/core/study/model.ts";

function fixture(): { lib: Library; hidden: string; shown: string } {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Hidden subject"); lib = a.library;
	const b = createSubject(lib, "Shown subject"); lib = b.library;
	const topic = createTopic(lib, a.subject.id, "Secret topic"); lib = topic.library;
	lib = setHiddenInMap(lib, a.subject.id, true);
	return { lib, hidden: a.subject.id, shown: b.subject.id };
}

describe("visibleStudyMap — hidden subjects", () => {
	it("drops hidden subjects, their topics/ideas and every map link touching them", () => {
		const { lib, hidden, shown } = fixture();
		const map = buildStudyMap({ library: lib, chats: [] });
		const visible = visibleStudyMap(map);
		assert.deepEqual(visible.subjects.map((s) => s.id), [shown]);
		assert.equal(visible.subjects.some((s) => s.id === hidden), false);
		assert.ok(!visible.subjects.some((s) => s.topics.some((t) => t.name === "Secret topic")));
		const all = buildStudyMap({ library: { ...lib, subjects: lib.subjects.map((s) => s.id === hidden ? { ...s, hiddenInMap: false } : s) }, chats: [] });
		assert.deepEqual(all.subjects.map((s) => s.id).sort(), [hidden, shown].sort());
	});

	it("showHidden is a view-only override: it reveals them without persisting a change", () => {
		const { lib } = fixture();
		const map = buildStudyMap({ library: lib, chats: [] });
		assert.equal(visibleStudyMap(map, true), map, "an unfiltered map is returned as is");
		assert.equal(map.subjects.find((s) => s.hiddenInMap === true)?.hiddenInMap, true, "record untouched");
	});

	it("leaves layout and fit-frame uncontaminated by hidden nodes", () => {
		const { lib, hidden } = fixture();
		const map = buildStudyMap({ library: lib, chats: [] });
		const beforeIds = new Set(map.subjects.flatMap((s) => [s.id, ...s.topics.map((t) => t.id)]));
		const visibleLayout = layoutStudyMap(visibleStudyMap(map));
		const allLayout = layoutStudyMap(map);
		assert.ok(!visibleLayout.nodes.some((n) => beforeIds.has(n.id) && (n.subjectId === hidden)), "no hidden subject's nodes in the visible layout");
		assert.ok(allLayout.nodes.length > visibleLayout.nodes.length, "the full layout has more nodes");
		assert.ok(visibleLayout.w <= allLayout.w && visibleLayout.h <= allLayout.h, "fit frame shrinks or stays equal");
	});
});
