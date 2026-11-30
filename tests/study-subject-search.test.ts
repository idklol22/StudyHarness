/**
 * T184 — pure subject search, hidden-from-map filter, instructor round-trip,
 * and the chat-context instructor line. No IO, no DOM, no repo/data writes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createSubject, createTopic, emptyLibrary, isHiddenInMap, setHiddenInMap, setInstructor,
	type Library, type Subject,
} from "../src/core/study/model.ts";
import { searchSubjects, studyHighlightDecision, wordsMatch, foldWords } from "../src/core/study/subject-search.ts";
import { buildStudyMap, visibleStudyMap } from "../src/core/study/map.ts";
import { studyInstructions } from "../src/core/study/doctrine.ts";
import { searchHighlight } from "../src/core/graph-3d-focus.ts";

function fixture(): { lib: Library; ml: Subject; algo: Subject } {
	let lib = emptyLibrary();
	const ml = createSubject(lib, "Mathematics"); lib = ml.library;
	const algo = createSubject(lib, "Algorithms"); lib = algo.library;
	const calc = createTopic(lib, ml.subject.id, "Differential Calculus"); lib = calc.library;
	const subtopic = createTopic(lib, ml.subject.id, "Integral Calculus", calc.topic.id); lib = subtopic.library;
	lib = setInstructor(lib, ml.subject.id, "Prof. Élise");
	lib = setHiddenInMap(lib, algo.subject.id, true);
	return { lib, ml: lib.subjects.find((s) => s.id === ml.subject.id)!, algo: lib.subjects.find((s) => s.id === algo.subject.id)! };
}

describe("T184 subject search — word prefixes, accents, ranking", () => {
	it("matches word prefixes case- and accent-insensitively", () => {
		const { lib } = fixture();
		assert.deepEqual(searchSubjects(lib, "mat").map((h) => h.subject.name), ["Mathematics"]);
		assert.deepEqual(searchSubjects(lib, "MATHematics").map((h) => h.subject.name), ["Mathematics"]);
		assert.deepEqual(searchSubjects(lib, "elise").map((h) => h.match.field), ["instructor"]);
		assert.deepEqual(searchSubjects(lib, "Élise").map((h) => h.subject.name), ["Mathematics"]);
		assert.deepEqual(searchSubjects(lib, "diff calc").map((h) => h.subject.name), ["Mathematics"]);
	});

	it("ranks name > instructor > topic and reports the matched field/topic", () => {
		let lib = emptyLibrary();
		const a = createSubject(lib, "Calculus"); lib = a.library;
		const b = createSubject(lib, "Linear Algebra"); lib = b.library;
		lib = setInstructor(lib, b.subject.id, "Calculus");
		const c = createSubject(lib, "Physics"); lib = c.library;
		const topic = createTopic(lib, c.subject.id, "Calculus basics"); lib = topic.library;
		const hits = searchSubjects(lib, "calculus");
		assert.deepEqual(hits.map((h) => h.subject.name), ["Calculus", "Linear Algebra", "Physics"]);
		assert.deepEqual(hits.map((h) => h.match.field), ["name", "instructor", "topic"]);
		assert.equal(hits[1]!.match.snippet, "Instructor: Calculus");
		assert.match(hits[2]!.match.snippet, /matched in topic: Calculus basics/);
	});

	it("matches subtopics, keeps hidden subjects in search, and folds words defensively", () => {
		const { lib, algo } = fixture();
		assert.deepEqual(searchSubjects(lib, "integral").map((h) => h.subject.name), ["Mathematics"]);
		assert.ok(searchSubjects(lib, "algo").some((h) => h.subject.id === algo.id), "hidden subjects stay in search");
		assert.deepEqual(foldWords("Café—BASICS"), ["cafe", "basics"]);
		assert.equal(wordsMatch(["mat"], ["mathematics"]), true);
		assert.equal(wordsMatch(["mat", "xyz"], ["mathematics"]), false);
		assert.equal(wordsMatch([], ["mathematics"]), false);
	});

	it("empty query returns all subjects in library order", () => {
		const { lib } = fixture();
		assert.deepEqual(searchSubjects(lib, "  ").map((h) => h.subject.name), ["Mathematics", "Algorithms"]);
	});
});

describe("T184 model — instructor and hiddenInMap round-trip", () => {
	it("saves/clears instructor and toggles hidden with strict booleans", () => {
		const { lib, ml, algo } = fixture();
		assert.equal(ml.instructor, "Prof. Élise");
		assert.equal(ml.hiddenInMap, undefined, "unset is absent, never false-truthy");
		assert.equal(algo.hiddenInMap, true);
		assert.equal(isHiddenInMap(algo), true);
		assert.equal(isHiddenInMap(ml), false);
		const cleared = setInstructor(lib, ml.id, null);
		assert.equal(cleared.subjects.find((s) => s.id === ml.id)!.instructor, undefined);
		const shown = setHiddenInMap(lib, algo.id, false);
		assert.equal(isHiddenInMap(shown.subjects.find((s) => s.id === algo.id)!), false);
	});

	it("old records without the new fields load with safe defaults", () => {
		const legacy: Subject = { id: "old", name: "Old subject", createdAt: "", context: "" };
		assert.equal(isHiddenInMap(legacy), false);
		assert.equal(legacy.instructor, undefined);
		assert.equal(searchSubjects({ subjects: [legacy], topics: [] }, "old").length, 1);
		assert.equal(setHiddenInMap({ ...emptyLibrary(), subjects: [legacy] }, "old", true).subjects[0]!.hiddenInMap, true);
		assert.equal(isHiddenInMap({ hiddenInMap: "true" } as unknown as Subject), false, "truthy string is not hidden");
	});

	it("instructor appears in the chat context builder only when set", () => {
		const { lib, ml } = fixture();
		const placement = { subjectId: ml.id, startMode: "scratch" as const };
		const withInstructor = studyInstructions({ library: lib, placement, kind: "teach", mode: "plain" });
		assert.match(withInstructor, /Instructor: Prof\. Élise/);
		const cleared = setInstructor(lib, ml.id, null);
		const without = studyInstructions({ library: cleared, placement, kind: "teach", mode: "plain" });
		assert.doesNotMatch(without, /Instructor:/);
	});
});

describe("T184 hidden-subject map filter — pure, before layout/fit-frame", () => {
	it("removes hidden subjects, their topic nodes and links from the map", () => {
		let lib = emptyLibrary();
		const a = createSubject(lib, "Visible"); lib = a.library;
		const b = createSubject(lib, "Secret"); lib = b.library;
		const topic = createTopic(lib, b.subject.id, "Hidden topic"); lib = topic.library;
		createTopic(lib, a.subject.id, "Shown topic");
		lib = setHiddenInMap(lib, b.subject.id, true);
		lib = {
			...lib,
			materials: [{
				id: "m1", sha256: "a".repeat(64), fileName: "shared.pdf", pageCount: 1, bytes: 1,
				scope: { subjectId: a.subject.id }, addedAt: "",
			}],
		};
		const map = buildStudyMap({ library: lib, chats: [] });
		const visible = visibleStudyMap(map);
		assert.deepEqual(visible.subjects.map((s) => s.name), ["Visible"]);
		assert.ok(!map.subjects.find((s) => s.id === b.subject.id)!.topics.some((t) => t.id === topic.topic.id) === false, "built map still has the hidden topic before filter");
		const hubIds = new Set(visible.subjects.map((s) => s.id));
		const topicIds = new Set(visible.subjects.flatMap((s) => s.topics.map((t) => t.id)));
		assert.ok(!topicIds.has(topic.topic.id), "hidden topic node removed");
		assert.ok(!hubIds.has(b.subject.id));
	});

	it("showHidden is a view-only override that never persists", () => {
		const { lib, algo } = fixture();
		const map = buildStudyMap({ library: lib, chats: [] });
		const revealed = visibleStudyMap(map, true);
		assert.equal(revealed, map, "override returns the same map object");
		assert.equal(setHiddenInMap(lib, algo.id, false).subjects.find((s) => s.id === algo.id)!.hiddenInMap, false);
	});

	it("highlight decision is pure and clears on an empty query", () => {
		const ids = new Set(["s1"]);
		assert.deepEqual(searchHighlight("mat", ["s1"]), { active: true, highlightIds: ["s1"] });
		assert.deepEqual(searchHighlight("   ", ["s1"]), { active: false, highlightIds: [] });
		assert.deepEqual(studyHighlightDecision(ids, "mat"), { highlighted: ids, dimmed: true });
		assert.equal(studyHighlightDecision(ids, ""), null);
		assert.equal(studyHighlightDecision(new Set(), "mat")!.dimmed, false);
	});
});
