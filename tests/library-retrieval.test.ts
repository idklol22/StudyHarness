/**
 * T136 — token-lean library retrieval: the capped index header, the BM25
 * ranker, section selection/neighbourhood and tool-argument validation
 * (node:test via tsx).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	INDEX_HEADER_MAX_CHARS,
	buildIndexHeader,
	neighbourhood,
	rankSections,
	selectSection,
	viewFromT135Index,
	type IndexFile,
	type LibraryIndexView,
} from "../src/core/library-index.ts";
import { studyTools, type StudyToolPorts } from "../src/agent/tools/study.ts";
import { emptyCards } from "../src/core/study/cards.ts";
import { emptyLibrary } from "../src/core/study/model.ts";

const file = (id: string, title: string, summary: string, outline: IndexFile["outline"] = []): IndexFile => ({
	id, subjectId: "s1", title, pages: 40, summary, outline,
});
const view = (subjects: Array<{ id: string; name: string; files: IndexFile[] }>): LibraryIndexView => ({ subjects });
const textOf = (result: unknown): string => {
	const content = (result as { content?: Array<{ type?: string; text?: string }> }).content;
	return (content ?? []).map((block) => block.type === "text" ? block.text ?? "" : "").join("\n");
};

const SEMAPHORE_INDEX = view([
	{
		id: "os", name: "OS & Networks", files: [file(
			"os1", "Operating Systems Notes",
			"Covers processes, threads, memory and networking basics.",
			[
				{ heading: "Process scheduling", pages: { from: 1, to: 4 } },
				{ heading: "Semaphores and mutexes", pages: { from: 5, to: 11 } },
				{ heading: "Deadlock", pages: { from: 12, to: 18 } },
			],
		)],
	},
	{
		id: "alg", name: "Algorithms", files: [file(
			"a1", "Sorting Algorithms",
			"A summary discussing diagrams of many topics including semaphores in passing.",
			[
				{ heading: "Quicksort", pages: { from: 1, to: 9 } },
				{ heading: "Graph traversal", pages: { from: 10, to: 20 } },
			],
		)],
	},
	{
		id: "db", name: "Databases", files: [file("d1", "Database Systems", "Storage and queries.")],
	},
]);

describe("buildIndexHeader", () => {
	it("stays within the 1200-token (~4800 char) budget on a 300-file fixture and replaces omitted files with per-subject counts", () => {
		const subjects = ["Algorithms", "Databases", "Networks"].map((name, si) => ({
			id: `s${si}`, name,
			files: Array.from({ length: 100 }, (_, i) => {
				const id = `mat_${si}_${i}`;
				return file(id, `Lecture ${i}`, `Lecture ${i} in ${name} covers many detailed topics and examples for the course this term.`);
			}),
		}));
		const index = view(subjects);
		const snapshot = JSON.stringify(index);
		const header = buildIndexHeader(index, [], "detailed topics");
		assert.ok(header.length <= INDEX_HEADER_MAX_CHARS, `${header.length} <= ${INDEX_HEADER_MAX_CHARS}`);
		assert.match(header, /^S Algorithms \(100 files\)/);
		assert.match(header, /more files/);
		const shown = header.match(/mat_\d+_\d+/g) ?? [];
		assert.ok(shown.length < 300, "most files were omitted");
		assert.equal(JSON.stringify(index), snapshot, "input is not mutated");
	});

	it("keeps open files even when their score is zero, and honours openFileIds", () => {
		const index = view([
			{
				id: "s1", name: "Library", files: [
					file("hot", "Semaphores", "A summary about semaphores.", [{ heading: "Semaphores", pages: { from: 1, to: 2 } }]),
					file("cold", "Unrelated species", "Nothing to do with the query.", [{ heading: "Whales", pages: { from: 3, to: 4 } }]),
				],
			},
		]);
		const header = buildIndexHeader(index, [], "semaphores", { openFileIds: ["cold"], maxChars: 100 });
		assert.match(header, /cold Unrelated species/, "an open zero-score file survives truncation");
	});

	it("keeps subject headers and per-subject count lines pinned when open files force truncation", () => {
		const index = view([
			{
				id: "s1", name: "Alpha", files: [
					file("keep-me", "Notes", "Semaphores.", [{ heading: "Semaphores", pages: { from: 1, to: 2 } }]),
					file("omit1", "Other notes A", ""), file("omit2", "Other notes B", ""),
				],
			},
			{ id: "s2", name: "Beta", files: [file("b1", "Lecture", "")] },
		]);
		for (const maxChars of [80, 100]) {
			const header = buildIndexHeader(index, [], "zzzz", { maxChars, openFileIds: ["keep-me"] });
			assert.ok(header.length <= maxChars);
			assert.match(header, /^S Alpha \(3 files\)/m, "the subject header is not pushed to the tail");
			assert.match(header, /  keep-me Notes/, "the zero-score open file still survives");
			assert.match(header, /… 2 more files/, "the per-subject count line survives too");
		}
	});

	it("uses the visible-context titles to keep open files", () => {
		const index = view([{
			id: "s1", name: "Library", files: [
				file("keep", "Operating Systems Notes", "A long summary that fills the header budget for this subject."),
				file("drop", "Completely different material", "Another long summary that fills the header budget for this subject."),
			],
		}]);
		const header = buildIndexHeader(index, [{ kind: "pdf", title: "Operating Systems Notes", page: 3 }], "zzzz", { maxChars: 90 });
		assert.match(header, /keep Operating Systems Notes/);
	});

	it("returns an empty string for an empty index and never mutates its inputs", () => {
		assert.equal(buildIndexHeader(view([]), [], "anything"), "");
		const index = SEMAPHORE_INDEX;
		const before = JSON.stringify(index);
		buildIndexHeader(index, [], "semaphores");
		assert.equal(JSON.stringify(index), before);
	});

	it("never truncates mid-line beyond the cap", () => {
		const index = view([{
			id: "s1", name: "Library",
			files: Array.from({ length: 20 }, (_, i) => file(`f${i}`, `File number ${i}`,
				`A summary of file with several descriptive words that fill the line and keep going for a while with more text here.`,
				[{ heading: `Words ${i}`, pages: { from: 1, to: 10 } }])),
		}]);
		const header = buildIndexHeader(index, [], "words", { maxChars: 400 });
		assert.ok(header.length <= 400);
		const lines = header.split("\n");
		assert.ok(lines.some((line) => line.endsWith("…")), "a truncated line ends with an ellipsis");
		for (const line of lines) assert.ok(!(line.startsWith("  ") && line.includes("…") && !line.endsWith("…")), "no mid-token cut");
	});

	it("keeps a zero-score open file in the LAST subject under the final char cap", () => {
		const index = view([
			{ id: "s1", name: "First subject with a long name", files: [file("early", "A long early file title", "")] },
			{ id: "s2", name: "Last subject", files: [file("late-open", "Target open file", "")] },
		]);
		const header = buildIndexHeader(index, [], "zzzz", { openFileIds: ["late-open"], maxChars: 60 });
		assert.ok(header.length <= 60);
		assert.match(header, /late-open Target open file/, "the open file survives the last-resort cut");
	});

	it("dedupes file ids in the overflow branch, first occurrence wins", () => {
		const duplicate = file("dup", "First copy", "A summary that is long enough to overflow the small header budget for sure.");
		const index = view([
			{ id: "s1", name: "Alpha", files: [duplicate] },
			{ id: "s2", name: "Beta", files: [{ ...duplicate, title: "Second copy", subjectId: "s2" }] },
		]);
		const header = buildIndexHeader(index, [], "zzzz", { maxChars: 80, openFileIds: ["dup"] });
		assert.equal((header.match(/dup /g) ?? []).length, 1, "the duplicated id is shown once");
		assert.match(header, /dup First copy/, "first occurrence wins");
	});
});

describe("rankSections", () => {
	it("ranks the semaphores section in the OS & Networks file first", () => {
		const ranked = rankSections(SEMAPHORE_INDEX, "a diagram of semaphores");
		assert.equal(ranked[0]!.fileId, "os1");
		assert.equal(ranked[0]!.section, "Semaphores and mutexes");
		assert.deepEqual(ranked[0]!.pages, { from: 5, to: 11 });
	});

	it("weighs a title match more than a summary-only match", () => {
		const outline = [{ heading: "Basics", pages: { from: 1, to: 40 } }];
		const index = view([{
			id: "s", name: "S", files: [
				file("title", "Semaphores in practice", "An ordinary summary.", outline),
				file("summaryOnly", "Lecture notes", "This summary mentions semaphores once.", outline),
			],
		}]);
		const ranked = rankSections(index, "semaphores");
		assert.equal(ranked[0]!.fileId, "title");
	});

	it("excludes generated material from ranking while deduping by id", () => {
		const outline = [{ heading: "Semaphores", pages: { from: 1, to: 4 } }];
		const index = view([{
			id: "s", name: "Library", files: [
				{ ...file("generated", "Semaphores generated note", "Semaphores explained.", outline), generated: true },
				file("real", "Semaphores lecture", "Semaphores explained.", outline),
				file("real", "Duplicate copy", "Semaphores explained.", outline),
			],
		}]);
		const ranked = rankSections(index, "semaphores");
		assert.equal(ranked.length, 1);
		assert.equal(ranked[0]!.fileId, "real");
		assert.equal(ranked[0]!.file, "Semaphores lecture");
	});

	it("returns [] for stopword-only or tiny queries", () => {
		assert.deepEqual(rankSections(SEMAPHORE_INDEX, "the of a an and or to in for on with is what how why"), []);
		assert.deepEqual(rankSections(SEMAPHORE_INDEX, "a of to"), []);
		assert.deepEqual(rankSections(SEMAPHORE_INDEX, "  "), []);
	});

	it("honours the limit and breaks ties stably", () => {
		const index = view([
			{ id: "z", name: "Zebra", files: [file("z1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
			{ id: "a", name: "Alpha", files: [file("a1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
			{ id: "b", name: "Beta", files: [file("b1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
			{ id: "c", name: "Gamma", files: [file("c1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
			{ id: "d", name: "Delta", files: [file("d1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
			{ id: "e", name: "Epsilon", files: [file("e1", "Shared title", "Same words.", [{ heading: "Same heading", pages: { from: 1, to: 2 } }])] },
		]);
		const five = rankSections(index, "shared", 5);
		assert.equal(five.length, 5);
		assert.deepEqual(five.map((r) => r.subject), ["Alpha", "Beta", "Delta", "Epsilon", "Gamma"]);
		assert.deepEqual(rankSections(index, "shared"), five.map((r) => ({ ...r })));
	});
});

describe("selectSection / neighbourhood", () => {
	const f = SEMAPHORE_INDEX.subjects[0]!.files[0]!;

	it("resolves exact headings, case-insensitive headings and page ranges", () => {
		assert.equal(selectSection(f, "Semaphores and mutexes")?.heading, "Semaphores and mutexes");
		assert.equal(selectSection(f, "  semaphores and MUTEXES  ")?.heading, "Semaphores and mutexes");
		assert.equal(selectSection(f, "5-11")?.heading, "Semaphores and mutexes");
		assert.equal(selectSection(f, "5–11")?.heading, "Semaphores and mutexes");
		assert.equal(selectSection(f, "nosuchsection"), undefined);
		assert.equal(selectSection(f, ""), undefined);
	});

	it("returns before/after one-line summaries (with a stored-text snippet when there is one), and undefined at the ends", () => {
		const middle = selectSection(f, "Semaphores and mutexes")!;
		const around = neighbourhood(f, middle);
		assert.equal(around.before?.heading, "Process scheduling");
		assert.match(around.before!.summary, /1–4/);
		assert.match(around.before!.summary, /processes, threads, memory/, "falls back to the file summary");
		assert.equal(around.after?.heading, "Deadlock");
		assert.match(around.after!.summary, /12–18/);
		assert.deepEqual(neighbourhood(f, f.outline[0]!).before, undefined);
		assert.deepEqual(neighbourhood(f, f.outline[f.outline.length - 1]!).after, undefined);
	});

	it("uses a bounded stored-text snippet for a neighbour when supplied", () => {
		const middle = selectSection(f, "Semaphores and mutexes")!;
		const around = neighbourhood(f, middle, {
			sectionText: (s) => s.heading === "Process scheduling" ? "  A process is a program in execution and competes for CPU time.  " : "",
		});
		assert.match(around.before!.summary, /A process is a program in execution/);
		assert.ok(around.before!.summary.length < 200, "the snippet is bounded to one line");
		assert.match(around.after!.summary, /pp\. 12–18/, "no text → honest page range");
	});

	it("keeps the honest page-range case when neither stored text nor a file summary exists", () => {
		const bare = { ...f, summary: "" };
		const around = neighbourhood(bare, bare.outline[1]!);
		assert.equal(around.before!.summary, "pp. 1–4");
		assert.equal(around.after!.summary, "pp. 12–18");
	});
});

describe("tool argument validation", () => {
	const ports: StudyToolPorts = {
		library: () => emptyLibrary(),
		placement: () => ({ subjectId: "s1", startMode: "scratch" as const }),
		libraryIndex: () => SEMAPHORE_INDEX,
		async lookup() { return ""; },
		async read() { return ""; },
		async pageTextRuns() { return []; },
		async figure() { return { data: "", mimeType: "image/png" as const, width: 1, height: 1, snapshotId: "" }; },
		async pageFigure() { return { data: "", mimeType: "image/png" as const, width: 1, height: 1, snapshotId: "" }; },
		async addMaterial(input) { return { id: "saved", subjectId: input.scope.subjectId, fileName: input.fileName }; },
		async visualSpawn() { return { svg: "<svg/>" }; },
		cards: () => [{ key: "s1", group: "General", set: emptyCards() }],
		saveCards() {},
		ownCardKey: () => ({ key: "s1", group: "General" }),
		notes: { outline: () => "", async add() { return ""; }, async edit() { return ""; } },
	};

	it("rejects unknown file ids in both new tools with invalidInputResult", async () => {
		const tools = studyTools(ports, "plain");
		const found = await tools.find_in_library!.execute("call-1", { query: "semaphores", fileId: "unknown-id" });
		assert.equal(found.isError, true);
		assert.deepEqual((found.details as { problems?: string[] }).problems, ['Unknown file id "unknown-id".']);
		const read = await tools.read_section!.execute("call-2", { fileId: "unknown-id", section: "Semaphores and mutexes" });
		assert.equal(read.isError, true);
		assert.deepEqual((read.details as { problems?: string[] }).problems, ['Unknown file id "unknown-id".']);
	});

	it("returns matching sections and one section's text without a whole file", async () => {
		const tools = studyTools({ ...ports, findInLibrary: (q) => rankSections(SEMAPHORE_INDEX, q), readSection: (id, range) => ({
			fileId: id, title: "Operating Systems Notes", section: "Semaphores and mutexes",
			pages: { from: 5, to: 11 }, text: "A semaphore is a synchronisation primitive.",
		}) }, "plain");
		const found = await tools.find_in_library!.execute("call-3", { query: "semaphores" });
		assert.equal(found.isError, undefined);
		assert.match(textOf(found), /OS & Networks › Operating Systems Notes, Semaphores and mutexes, pp\. 5–11/);
		const read = await tools.read_section!.execute("call-4", { fileId: "os1", section: "5-11" });
		assert.match(textOf(read), /A semaphore is a synchronisation primitive\./);
		assert.match(textOf(read), /Operating Systems Notes › Semaphores and mutexes, pp\. 5–11/);
		assert.equal((read.details as { fileId?: string }).fileId, "os1");
	});

	it("uses the port's resolved heading/pages/title for both the model text and the UI details", async () => {
		const tools = studyTools({ ...ports, readSection: () => ({
			fileId: "os1", title: "Stored OS Notes", section: "Semaphores and mutexes",
			pages: { from: 6, to: 12 }, text: "Only this section's stored text.",
		}) }, "plain");
		// The model used a differently-cased heading; the port resolves it to the
		// stored heading/pages, which must win over the locally re-derived ones.
		const read = await tools.read_section!.execute("call-6", { fileId: "os1", section: "semaphores and MUTEXES" });
		const d = read.details as { title?: string; section?: string; pages?: { from: number; to: number }; sectionText?: string };
		assert.equal(d.title, "Stored OS Notes");
		assert.equal(d.section, "Semaphores and mutexes");
		assert.deepEqual(d.pages, { from: 6, to: 12 });
		assert.equal(d.sectionText, "Only this section's stored text.");
		assert.match(textOf(read), /Stored OS Notes › Semaphores and mutexes, pp\. 6–12/);
	});

	it("reports missing extracted text honestly, never as an error", async () => {
		const tools = studyTools({ ...ports, readSection: () => ({
			fileId: "os1", title: "Operating Systems Notes", section: "Semaphores and mutexes",
			pages: { from: 5, to: 11 }, text: "",
			before: { heading: "Process scheduling", summary: "pp. 1–4" },
		}) }, "plain");
		const read = await tools.read_section!.execute("call-5", { fileId: "os1", section: "Semaphores and mutexes" });
		assert.notEqual(read.isError, true);
		assert.match(textOf(read), /Semaphores and mutexes \(pp\. 5–11\): no extracted text yet/);
		assert.match(textOf(read), /Process scheduling/);
	});
});
