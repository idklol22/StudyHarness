import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanPages, cleanPageText, topicNameProblem } from "../src/core/study/text-quality.ts";

test("junk topic names are rejected", () => {
	for (const n of ["ThJ bszc", "Cne / Off C", "mhorr QømczLuv cy ftnÆ", "poci ho t 1/2", "Lecture 2 Introduction to"]) assert.notEqual(topicNameProblem(n), null, n);
});
test("real topic names are kept", () => {
	for (const n of ["Hilbert space operators", "Basics of Security", "Quantum teleportation", "Density matrices"]) assert.equal(topicNameProblem(n), null, n);
});
test("noisy OCR lines are dropped, real ones kept", () => {
	const t = "ThJ bszc\nHilbert space operators\nmhorr QømczLuv cy ftnÆ\nA unitary operator preserves inner products";
	assert.equal(cleanPageText(t), "Hilbert space operators\nA unitary operator preserves inner products");
	assert.deepEqual(cleanPages({ 1: "ThJ bszc\nCne / Off C\npoci ho t 1/2", 2: "Quantum gates act on qubits" }), { 2: "Quantum gates act on qubits" });
});
