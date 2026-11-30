/**
 * 01-T160 — topic hierarchy: migration of old libraries, cycle/depth-safe create and move, promote vs
 * cascade delete, file/progress roll-up and the one-tile-per-top-level-topic board. Pure where possible;
 * the service cases use a fake PDF engine and a temp store (no real IO outside the temp folder).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { buildSubjectBoard } from "../src/core/study/board.ts";
import type { Card } from "../src/core/study/cards.ts";
import { addDeadline } from "../src/core/study/deadlines.ts";
import { createSchedule } from "../src/core/study/fsrs.ts";
import {
	addMaterial, createSubject, createTopic, deleteSubject, deleteTopic, emptyLibrary,
	materialsIn, materialsUnder, topLevelTopicsOf, topicsOf, type Library, type Topic,
} from "../src/core/study/model.ts";
import {
	MAX_TOPIC_DEPTH, childrenOf, descendantTopicIds, migrateTopicParents, topicBranch, topicDepth, validateMove,
} from "../src/core/study/topic-tree.ts";
import { createStudyService, StudyInputError, type StudyPdf } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const HASH = (c: string) => c.repeat(64);
const legacy = (id: string, subjectId: string, name: string, parentId?: string | null, order = 0): Topic =>
	({ id, subjectId, name, parentId: parentId ?? null, order, createdAt: "2026-01-01T00:00:00Z", context: "" });

function tree() {
	let lib = emptyLibrary();
	const s = createSubject(lib, "Operating Systems"); lib = s.library;
	const a = createTopic(lib, s.subject.id, "Scheduling"); lib = a.library;
	const b = createTopic(lib, s.subject.id, "Memory"); lib = b.library;
	const c = createTopic(lib, s.subject.id, "Paging", a.topic.id); lib = c.library;
	const d = createTopic(lib, s.subject.id, "TLB", c.topic.id); lib = d.library;
	return { lib, s: s.subject, a: a.topic, b: b.topic, c: c.topic, d: d.topic };
}

describe("migration of old topic parents", () => {
	it("normalises missing, dangling and foreign parents without a version bump", () => {
		const other = createSubject(emptyLibrary(), "Algorithms");
		let lib: Library = { ...other.library, subjects: [...other.library.subjects, { id: "s1", name: "OS", createdAt: "t", context: "" }] };
		const topics = [
			{ ...legacy("missing", "s1", "Missing"), parentId: undefined as unknown as null },
			legacy("dangling", "s1", "Dangling", "gone"),
			legacy("foreign", "s1", "Foreign", other.subject.id),
		];
		lib = { ...lib, topics };
		const migrated = migrateTopicParents(lib);
		assert.deepEqual(migrated.topics.map((t) => t.parentId), [null, null, null]);
		assert.equal(migrated.version, 1);
		assert.equal(migrated.subjects, lib.subjects, "other library fields pass through");
		assert.deepEqual(migrateTopicParents(migrated), migrated, "idempotent");
	});

	it("breaks a cycle at the closing topic and clamps depths over three", () => {
		const lib: Library = {
			...emptyLibrary(),
			subjects: [{ id: "s", name: "S", createdAt: "t", context: "" }],
			topics: [
				legacy("a", "s", "A", "b"), legacy("b", "s", "B", "a"),
				legacy("d1", "s", "D1", null), legacy("d2", "s", "D2", "d1"),
				legacy("d3", "s", "D3", "d2"), legacy("d4", "s", "D4", "d3"),
			],
		};
		const migrated = migrateTopicParents(lib);
		const by = new Map(migrated.topics.map((t) => [t.id, t]));
		assert.equal(by.get("b")!.parentId, null, "B closes the A↔B cycle");
		assert.equal(by.get("d4")!.parentId, "d2", "the too-deep topic moves up to its grandparent");
		for (const t of migrated.topics) assert.ok(topicDepth(migrated, t.id) <= MAX_TOPIC_DEPTH, t.id);
		assert.deepEqual(migrateTopicParents(migrated), migrated);
		assert.equal(migrated.version, 1);
	});

	it("depth and descendants stay bounded even on a cyclic library", () => {
		const lib: Library = { ...emptyLibrary(), topics: [legacy("a", "s", "A", "b"), legacy("b", "s", "B", "a"), legacy("c", "s", "C", "b")] };
		assert.ok(topicDepth(lib, "a") <= 3);
		assert.ok(!descendantTopicIds(lib, "a").includes("a"));
		assert.equal(new Set(descendantTopicIds(lib, "a")).size, descendantTopicIds(lib, "a").length);
		assert.deepEqual(childrenOf(lib, null), []);
	});

	it("the store migrates on read and never rewrites the file or the version", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-migrate-"));
		try {
			fs.writeFileSync(path.join(root, "library.json"), JSON.stringify({
				version: 1, subjects: [{ id: "s", name: "S", createdAt: "t", context: "" }],
				topics: [{ id: "a", subjectId: "s", name: "A", order: 0, createdAt: "t", context: "" }], materials: [],
			}));
			const before = fs.readFileSync(path.join(root, "library.json"), "utf8");
			const read = createStudyStore(root).readLibrary();
			assert.equal(read.version, 1);
			assert.equal(read.topics[0]!.parentId, null);
			assert.equal(fs.readFileSync(path.join(root, "library.json"), "utf8"), before);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
});

describe("create and validate topic parents", () => {
	it("createTopic sets parentId and keeps sibling uniqueness under that parent", () => {
		const { lib, s, a, c } = tree();
		const child = createTopic(lib, s.id, "TLB", a.id);
		assert.equal(child.created, true);
		assert.equal(child.topic.parentId, a.id);
		assert.throws(() => createTopic(child.library, s.id, "TLB", a.id), /already exists here/, "a same-name sibling is refused");
		assert.equal(createTopic(child.library, s.id, "SCHEDULING").created, false, "create-on-the-spot at top level is still idempotent by name");
		const elsewhere = createTopic(child.library, s.id, "TLB");
		assert.equal(elsewhere.created, true, "the same name under a different parent is fine");
		const nested = createTopic(elsewhere.library, s.id, "Deep", c.id);
		assert.equal(nested.topic.parentId, c.id, "depth 3 is allowed");
		assert.throws(() => createTopic(nested.library, s.id, "Too deep", nested.topic.id), /at most 3 levels/);
		assert.deepEqual(topLevelTopicsOf(elsewhere.library, s.id).map((t) => t.name), ["Scheduling", "Memory", "TLB"]);
		assert.equal(topicsOf(elsewhere.library, s.id).length, 6, "topicsOf stays flat");
	});

	it("createTopic refuses an unknown or foreign parent", () => {
		const { lib, s } = tree();
		assert.throws(() => createTopic(lib, s.id, "X", "no-such-topic"), /no longer exists/);
		const other = createSubject(lib, "Algorithms");
		const alien = createTopic(other.library, other.subject.id, "Graphs");
		assert.throws(() => createTopic(alien.library, s.id, "X", alien.topic.id), /another subject/);
	});

	it("validateMove refuses self, cycles, depth four, cross-subject and duplicate siblings", () => {
		const { lib, s, a, b, c, d } = tree();
		const other = createSubject(lib, "Algorithms");
		const alien = createTopic(other.library, other.subject.id, "Graphs");
		assert.match(validateMove(lib, a.id, a.id)!, /own parent/);
		assert.match(validateMove(lib, a.id, d.id)!, /own subtopic/);
		assert.match(validateMove(alien.library, alien.topic.id, a.id)!, /another subject/);
		// d is at depth 3: moving any leaf under it would make depth 4.
		const leaf = createTopic(lib, s.id, "Leaf");
		assert.match(validateMove(leaf.library, leaf.topic.id, d.id)!, /at most 3 levels/);
		// b has the same name as no child of a yet; give a a "Memory" child and try to move b under a.
		const clash = createTopic(lib, s.id, "Memory", a.id);
		assert.match(validateMove(clash.library, b.id, a.id)!, /already exists here/);
		assert.equal(validateMove(lib, b.id, a.id), null, "valid move under a parent");
		assert.equal(validateMove(lib, c.id, null), null, "valid move back to top level");
		assert.equal(validateMove(lib, "missing", null), "That topic no longer exists.");
		void s;
	});
});

describe("delete modes", () => {
	it("promote moves children, files, notes/cards and deadlines to the parent", () => {
		let { lib, s, a, c, d } = tree();
		const own = addMaterial(lib, { sha256: HASH("a"), fileName: "paging.pdf", pageCount: 5, bytes: 1, scope: { subjectId: s.id, topicId: c.id } }); lib = own.library;
		// The parent already has the same hash with FEWER pages: the larger copy wins, no duplicate ref.
		const smaller = addMaterial(lib, { sha256: HASH("a"), fileName: "old.pdf", pageCount: 2, bytes: 1, scope: { subjectId: s.id, topicId: a.id } }); lib = smaller.library;
		const grand = addMaterial(lib, { sha256: HASH("b"), fileName: "tlb.pdf", pageCount: 9, bytes: 1, scope: { subjectId: s.id, topicId: d.id } }); lib = grand.library;
		let withDeadlines = addDeadline(lib, { subjectId: s.id, topicId: c.id, title: "Paging quiz", due: "2026-12-01", kind: "quiz" }).library;
		withDeadlines = addDeadline(withDeadlines, { subjectId: s.id, title: "Subject exam", due: "2026-12-02", kind: "exam" }).library;
		const removal = deleteTopic(withDeadlines, c.id);
		assert.equal(removal.library.topics.some((t) => t.id === c.id), false);
		assert.equal(removal.library.topics.find((t) => t.id === d.id)!.parentId, a.id, "children move up");
		const promoted = materialsIn(removal.library, { subjectId: s.id, topicId: a.id });
		assert.equal(promoted.length, 1, "the shared file is not duplicated in the target scope");
		assert.equal(promoted[0]!.pageCount, 5, "the largest page count wins");
		assert.deepEqual(materialsIn(removal.library, { subjectId: s.id, topicId: d.id }).map((m) => m.fileName), ["tlb.pdf"]);
		assert.deepEqual(removal.library.deadlines?.map((x) => x.topicId ?? null), [a.id, null]);
		assert.deepEqual(removal.orphaned, [], "promoting orphans nothing");
	});

	it("promoting a top-level topic moves its materials subject-wide", () => {
		const { lib, s, a } = tree();
		const m = addMaterial(lib, { sha256: HASH("c"), fileName: "sched.pdf", pageCount: 4, bytes: 1, scope: { subjectId: s.id, topicId: a.id } });
		const after = deleteTopic(m.library, a.id).library;
		assert.deepEqual(materialsIn(after, { subjectId: s.id }).map((x) => x.fileName), ["sched.pdf"]);
		assert.equal(after.topics.some((t) => t.id === a.id), false);
	});

	it("cascade removes the whole branch and reports orphaned hashes", () => {
		let { lib, s, a, b, c, d } = tree();
		const other = createSubject(lib, "Algorithms");
		const stay = createTopic(other.library, other.subject.id, "Graphs"); lib = stay.library;
		const shared = addMaterial(lib, { sha256: HASH("a"), fileName: "shared.pdf", pageCount: 3, bytes: 1, scope: { subjectId: s.id, topicId: c.id } }); lib = shared.library;
		const kept = addMaterial(lib, { sha256: HASH("a"), fileName: "shared.pdf", pageCount: 3, bytes: 1, scope: { subjectId: other.subject.id, topicId: stay.topic.id } }); lib = kept.library;
		const only = addMaterial(lib, { sha256: HASH("b"), fileName: "only.pdf", pageCount: 3, bytes: 1, scope: { subjectId: s.id, topicId: d.id } }); lib = only.library;
		const removal = deleteTopic(lib, a.id, "cascade");
		assert.deepEqual(removal.library.topics.map((t) => t.id).sort(), [b.id, stay.topic.id].sort(), "only unrelated topics remain");
		assert.deepEqual(removal.orphaned, [HASH("b")], "the hash still referenced by the unrelated topic survives");
		assert.equal(removal.library.materials.length, 1);
	});

	it("deleting a subject removes topics at any depth, with no dangling id", () => {
		const { lib, s } = tree();
		const after = deleteSubject(lib, s.id).library;
		assert.equal(after.topics.length, 0);
		assert.ok(after.materials.every((m) => m.scope.subjectId !== s.id));
	});
});

describe("roll-up and board", () => {
	it("topicBranch and materialsUnder dedupe descendant files by hash, largest page count wins", () => {
		let { lib, s, a, c, d } = tree();
		const one = addMaterial(lib, { sha256: HASH("a"), fileName: "small.pdf", pageCount: 2, bytes: 1, scope: { subjectId: s.id, topicId: c.id } }); lib = one.library;
		const two = addMaterial(lib, { sha256: HASH("a"), fileName: "large.pdf", pageCount: 7, bytes: 1, scope: { subjectId: s.id, topicId: d.id } }); lib = two.library;
		const three = addMaterial(lib, { sha256: HASH("b"), fileName: "other.pdf", pageCount: 3, bytes: 1, scope: { subjectId: s.id, topicId: d.id } }); lib = three.library;
		const branch = topicBranch(lib, a.id);
		assert.deepEqual(branch.topicIds, [a.id, c.id, d.id]);
		assert.deepEqual(branch.names, ["Scheduling", "Paging", "TLB"]);
		assert.equal(branch.materials.length, 2);
		assert.equal(branch.materials.find((m) => m.sha256 === HASH("a"))!.pageCount, 7);
		const rolled = materialsUnder(lib, { subjectId: s.id, topicId: a.id });
		assert.deepEqual(rolled.map((m) => m.fileName).sort(), ["large.pdf", "other.pdf"]);
		assert.deepEqual(materialsIn(lib, { subjectId: s.id, topicId: a.id }), [], "exact scope stays unchanged");
	});

	it("the board emits one tile per top-level topic, folding descendant cards and chats in", () => {
		const { lib, s, a, b, c, d } = tree();
		const now = Date.parse("2026-11-30T12:00:00Z");
		const card = (id: string, group: string): Card => ({
			id, q: `q-${id}`, a: `a-${id}`, group, createdBy: "agent", createdAt: now, updatedAt: now,
			schedule: { ...createSchedule(now), stability: 10 }, reviews: [],
		});
		const chats = [{ updatedAt: "2026-11-29T12:00:00Z", placement: { subjectId: s.id, topicIds: [d.id], startMode: "scratch" as const } }];
		const tiles = buildSubjectBoard({ subjectId: s.id, library: lib, cards: [card("x", c.name)], chats, now });
		assert.deepEqual(tiles.map((t) => t.name).sort(), ["Memory", "Scheduling"]);
		assert.equal(tiles.find((t) => t.name === "Scheduling")!.mastery, 100, "the subtopic card rolls up");
		assert.equal(tiles.find((t) => t.name === "Scheduling")!.lastStudied, "2026-11-29T12:00:00.000Z", "the grandchild chat rolls up");
		assert.equal(tiles.find((t) => t.name === "Memory")!.mastery, null);
		assert.deepEqual(buildSubjectBoard({ subjectId: "empty", library: lib, cards: [card("y", "General")], chats: [], now }), []);
		void b;
	});
});

describe("hierarchy through the service", () => {
	const roots: string[] = [];
	afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });
	const setup = () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-tree-")); roots.push(root);
		const pdf: StudyPdf = { async pageCount() { return 4; }, async texts() { return []; }, async render() { return []; } };
		const store = createStudyStore(root);
		return { svc: createStudyService(store, pdf), store };
	};

	it("creates subtopics, moves them safely, and wraps errors in StudyInputError", () => {
		const { svc } = setup();
		const sub = svc.createSubject("OS");
		const parent = svc.createTopic(sub.id, "Scheduling");
		const child = svc.createTopic(sub.id, "Paging", parent.id);
		assert.equal(svc.library().topics.find((t) => t.id === child.id)!.parentId, parent.id);
		assert.throws(() => svc.createTopic(sub.id, "paging", parent.id), StudyInputError, "sibling collision refused");
		svc.moveTopic(child.id, null);
		assert.equal(svc.library().topics.find((t) => t.id === child.id)!.parentId, null);
		svc.moveTopic(child.id, parent.id);
		assert.throws(() => svc.moveTopic(child.id, child.id), StudyInputError);
		assert.throws(() => svc.createTopic(sub.id, "X", "missing"), StudyInputError);
	});

	it("promote rekeys notes/cards and deadlines; cascade drops the whole branch", async () => {
		const { svc, store } = setup();
		const sub = svc.createSubject("OS");
		const parent = svc.createTopic(sub.id, "Scheduling");
		const child = svc.createTopic(sub.id, "Paging", parent.id);
		const grand = svc.createTopic(sub.id, "TLB", child.id);
		const bytes = Buffer.from("%PDF-1.4 paging");
		await svc.addMaterial({ bytes, fileName: "paging.pdf", scope: { subjectId: sub.id, topicId: child.id } });
		svc.addDeadline({ subjectId: sub.id, topicId: child.id, title: "Quiz", due: "2026-12-01", kind: "quiz" });
		store.writeDoc("cards", child.id, { version: 1, cards: [] });
		store.writeDoc("notes", `index_${child.id}`, [{ id: "nb1", title: "Notes", createdAt: "2026-11-01T00:00:00Z" }]);
		store.writeDoc("notes", "nb1", { version: 1, pages: [] });

		svc.deleteTopic(child.id);
		assert.equal(svc.library().topics.some((t) => t.id === child.id), false);
		assert.equal(svc.library().topics.find((t) => t.id === grand.id)!.parentId, parent.id);
		assert.equal(svc.library().materials.find((m) => m.scope.topicId === parent.id)!.fileName, "paging.pdf");
		assert.equal(svc.library().deadlines![0]!.topicId, parent.id);
		assert.equal(store.readDoc("cards", child.id, null), null, "the source scope's cards are removed");
		assert.notEqual(store.readDoc("cards", parent.id, null), null, "the cards are rekeyed to the parent");
		assert.equal(store.readDoc<Array<{ id: string }>>("notes", `index_${child.id}`, []).length, 0);
		assert.equal(store.readDoc<Array<{ id: string }>>("notes", `index_${parent.id}`, []).length, 1);
		assert.notEqual(store.readDoc("notes", "nb1", null), null, "notebooks keep their own ids");

		store.writeDoc("cards", grand.id, { version: 1, cards: [] });
		svc.deleteTopic(parent.id, "cascade");
		assert.deepEqual(svc.library().topics, [], "the whole branch is gone");
		assert.equal(svc.library().materials.length, 0);
		assert.equal(svc.library().deadlines?.length ?? 0, 0);
		assert.equal(store.readDoc("cards", grand.id, null), null);
		assert.equal(store.readDoc("cards", parent.id, null), null);
	});
});
