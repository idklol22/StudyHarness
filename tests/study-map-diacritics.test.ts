import assert from "node:assert/strict";
import { test } from "node:test";
import { createSubject, createTopic, emptyLibrary } from "../src/core/study/model.ts";
import { mergeIdeas, setIdeas } from "../src/core/study/ideas.ts";
import { buildStudyMap } from "../src/core/study/map.ts";

test("same idea written with and without accents links two subjects", () => {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Physics"); lib = a.library;
	const b = createSubject(lib, "History"); lib = b.library;
	const t = createTopic(lib, a.subject.id, "Waves"); lib = t.library;
	let n = 0;
	const id = () => `i${++n}`;
	lib = setIdeas(lib, { subjectId: a.subject.id, topicId: t.topic.id }, mergeIdeas([], [{ name: "Schrödinger equation", summary: "x" }], id));
	lib = setIdeas(lib, { subjectId: b.subject.id }, mergeIdeas([], [{ name: "Schrodinger equation", summary: "y" }], id));
	assert.equal(buildStudyMap({ library: lib, chats: [] }).links.length, 1);
});
