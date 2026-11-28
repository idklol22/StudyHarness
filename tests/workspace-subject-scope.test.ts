/** 01-T146 — the pure Workspace subject-scope rules. No IO, no clock. */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	inferWorkspaceSubject,
	sanitizeViewSubjects,
	shouldSwitchSubject,
	type ScopeEvidence,
} from "../src/core/study-space/subject-scope.ts";

const subjects = [
	{ id: "physics", name: "Physics" },
	{ id: "chemistry", name: "Chemistry" },
	{ id: "networks", name: "OS & Networks" },
];

const evidence = (over: Partial<ScopeEvidence> = {}): ScopeEvidence => ({
	openSubjectIds: [],
	query: "",
	subjects,
	...over,
});

test("open-tile majority wins in first-seen order", () => {
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ openSubjectIds: ["physics", "chemistry", "physics"] })),
		{ subjectId: "physics", reason: "open-tiles" },
	);
});

test("a tie resolves by first-seen, and the current subject wins among ties", () => {
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ openSubjectIds: ["physics", "chemistry"] })),
		{ subjectId: "physics", reason: "open-tiles" },
	);
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ openSubjectIds: ["physics", "chemistry"], currentSubjectId: "chemistry" })),
		{ subjectId: "chemistry", reason: "sticky" },
	);
});

test("an explicit query name beats an open-tile majority", () => {
	const decision = inferWorkspaceSubject(evidence({
		openSubjectIds: ["physics", "physics", "chemistry"],
		query: "Tell me about Chemistry today",
	}));
	assert.deepEqual(decision, { subjectId: "chemistry", reason: "query-name" });
});

test("an alias derived from a subject name also beats the majority", () => {
	for (const query of ["How do networks work?", "Tell me about OS please"]) {
		assert.deepEqual(
			inferWorkspaceSubject(evidence({
				openSubjectIds: ["physics", "physics"],
				query,
			})),
			{ subjectId: "networks", reason: "query-name" },
		);
	}
	// A short alias is a WHOLE word: "os" must not match the "os" inside "cost".
	assert.equal(
		inferWorkspaceSubject(evidence({ query: "What does this cost?" })).reason,
		"none",
	);
});

test("a lexical switch happens only past the fixed floor and the current-subject margin", () => {
	const belowFloor = inferWorkspaceSubject(evidence({
		currentSubjectId: "physics",
		query: "unrelated words",
		ranked: [{ subjectId: "chemistry", score: 2 }],
	}));
	assert.deepEqual(belowFloor, { subjectId: "physics", reason: "sticky" });

	const pastFloor = inferWorkspaceSubject(evidence({
		currentSubjectId: "physics",
		query: "unrelated words",
		ranked: [{ subjectId: "chemistry", score: 4 }],
	}));
	assert.deepEqual(pastFloor, { subjectId: "chemistry", reason: "query-lexical" });

	// Current subject's own best hit (4) raises the bar to 6, so a 5 does not switch.
	assert.deepEqual(
		inferWorkspaceSubject(evidence({
			currentSubjectId: "physics",
			query: "some detail",
			ranked: [{ subjectId: "chemistry", score: 5 }, { subjectId: "physics", score: 4 }],
		})),
		{ subjectId: "physics", reason: "sticky" },
	);
	assert.deepEqual(
		inferWorkspaceSubject(evidence({
			currentSubjectId: "physics",
			query: "some detail",
			ranked: [{ subjectId: "chemistry", score: 7 }, { subjectId: "physics", score: 4 }],
		})),
		{ subjectId: "chemistry", reason: "query-lexical" },
	);
});

test("a valid current subject is sticky on an unrelated query", () => {
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ currentSubjectId: "physics", query: "can you explain that again?" })),
		{ subjectId: "physics", reason: "sticky" },
	);
});

test("a stale current id is treated as no sticky subject", () => {
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ currentSubjectId: "deleted", query: "hello" })),
		{ subjectId: undefined, reason: "none" },
	);
});

test("the sole subject is a fallback when there is no signal", () => {
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ subjects: [subjects[0]!], query: "hello" })),
		{ subjectId: "physics", reason: "fallback" },
	);
	assert.deepEqual(
		inferWorkspaceSubject(evidence({ subjects: [subjects[0]!], openSubjectIds: ["chemistry"] })),
		{ subjectId: "chemistry", reason: "open-tiles" },
	);
});

test("no current and no evidence yields none", () => {
	assert.deepEqual(inferWorkspaceSubject(evidence()), { subjectId: undefined, reason: "none" });
});

test("sanitizeViewSubjects trims, drops junk/duplicates and caps at 24", () => {
	const raw = [" physics ", "", "  ", 7, null, "physics", "chemistry", ...Array.from({ length: 30 }, (_, i) => `s${i}`)];
	const clean = sanitizeViewSubjects(raw);
	assert.equal(clean.length, 24);
	assert.equal(clean[0], "physics");
	assert.equal(clean[1], "chemistry");
	assert.equal(new Set(clean).size, 24);
	assert.deepEqual(sanitizeViewSubjects("physics"), []);
});

test("shouldSwitchSubject only fires for an actual placement change", () => {
	assert.equal(shouldSwitchSubject(undefined, { subjectId: "physics", reason: "open-tiles" }), true);
	assert.equal(shouldSwitchSubject("chemistry", { subjectId: "physics", reason: "query-name" }), true);
	assert.equal(shouldSwitchSubject("physics", { subjectId: "physics", reason: "sticky" }), false);
	assert.equal(shouldSwitchSubject("physics", { reason: "none" }), false);
});
