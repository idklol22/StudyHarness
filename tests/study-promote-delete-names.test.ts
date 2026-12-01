import assert from "node:assert/strict";
import { test } from "node:test";
import { createSubject, createTopic, deleteTopic, emptyLibrary } from "../src/core/study/model.ts";

test("promote-delete does not rename children because another subject has a same-named root topic", () => {
	let lib = emptyLibrary();
	const a = createSubject(lib, "A"); lib = a.library;
	const b = createSubject(lib, "B"); lib = b.library;
	const other = createTopic(lib, b.subject.id, "Limits"); lib = other.library;
	const parent = createTopic(lib, a.subject.id, "Calculus"); lib = parent.library;
	const child = createTopic(lib, a.subject.id, "Limits", parent.topic.id); lib = child.library;
	const after = deleteTopic(lib, parent.topic.id).library;
	assert.equal(after.topics.find((t) => t.id === child.topic.id)?.name, "Limits");
});
