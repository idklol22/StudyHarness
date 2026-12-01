import assert from "node:assert/strict";
import { test } from "node:test";
import { matchTopics, normaliseTopicName } from "../src/core/topic-match.ts";

test("same idea across subjects matches as same", () => {
	assert.equal(matchTopics("Machine learning basics", "Introduction to machine learning")?.relation, "same");
	assert.equal(matchTopics("ML", "Machine Learning")?.relation, "same");
	assert.equal(matchTopics("NN", "Neural networks")?.relation, "same");
});
test("near-misses relate, unrelated and same-subject do not", () => {
	assert.equal(matchTopics("Basics of statistics", "Statistical Methods in AI")?.relation, "related");
	assert.equal(matchTopics("Calculus", "Poetry"), null);
	assert.equal(matchTopics("Calculus", "Calculus", true), null);
	assert.equal(matchTopics("", "Calculus"), null);
});
test("diacritics do not split words", () => {
	assert.equal(normaliseTopicName("Résumé"), normaliseTopicName("Resume"));
	assert.equal(matchTopics("Café culture", "Cafe culture")?.relation, "same");
});
