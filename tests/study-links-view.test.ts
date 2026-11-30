/**
 * 02-T163 (pure): explicit links reach the knowledge graph, index.md and the board,
 * and the shared-card union dedupes by card id. No DOM, no IO, fixed clock.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSubjectBoard } from "../src/core/study/board.ts";
import type { Card } from "../src/core/study/cards.ts";
import { createSchedule } from "../src/core/study/fsrs.ts";
import { knowledgeGraph } from "../src/core/study/knowledge-graph.ts";
import { renderIndexMarkdown, updateLibraryIndex } from "../src/core/study/library-index.ts";
import {
	type LinkEndpoint, type LinkRelation, type StudyLink, type LinksFile,
} from "../src/core/study/links.ts";
import { addIdea } from "../src/core/study/ideas.ts";
import { buildStudyMap } from "../src/core/study/map.ts";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";
import { unionSharedCards } from "../components/study/cards-panel.tsx";

const ep = (kind: LinkEndpoint["kind"], id: string): LinkEndpoint => ({ kind, id });
const link = (id: string, a: LinkEndpoint, b: LinkEndpoint, relation: LinkRelation = "same"): StudyLink => ({ id, a, b, relation });
const file = (...links: StudyLink[]): LinksFile => ({ version: 1, links });
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const NOW = new Date("2026-11-21T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => NOW.getTime() - daysAgo * DAY;

function fixture(): Library & { sA: string; sB: string; tA: string; tB: string; iA: string; iB: string } {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Physics"); lib = a.library;
	const ta = createTopic(lib, a.subject.id, "Motion"); lib = ta.library;
	lib = addIdea(lib, { subjectId: a.subject.id, topicId: ta.topic.id }, { name: "Velocity", summary: "Rate of change." });
	const b = createSubject(lib, "Mathematics"); lib = b.library;
	const tb = createTopic(lib, b.subject.id, "Calculus"); lib = tb.library;
	lib = addIdea(lib, { subjectId: b.subject.id, topicId: tb.topic.id }, { name: "Velocity", summary: "Rate of change." });
	return {
		...lib,
		sA: a.subject.id, sB: b.subject.id, tA: ta.topic.id, tB: tb.topic.id,
		iA: lib.topics.find((t) => t.id === ta.topic.id)!.ideas![0]!.id,
		iB: lib.topics.find((t) => t.id === tb.topic.id)!.ideas![0]!.id,
	};
}

describe("knowledgeGraph with explicit links", () => {
	it("adds a link edge with relation, skips unresolved endpoints, and never duplicates an auto edge", () => {
		const fixed = fixture();
		let lib: Library = fixed;
		const third = createSubject(lib, "Chemistry"); lib = third.library;
		lib = addIdea(lib, { subjectId: third.subject.id }, { name: "Velocity", summary: "Rate of change." });
		const map = buildStudyMap({ library: lib, chats: [] });
		const links = file(
			link("1", ep("topic", fixed.tA), ep("topic", fixed.tB), "related"),
			link("2", ep("idea", fixed.iA), ep("idea", "gone")),
			link("3", ep("idea", fixed.iA), ep("idea", fixed.iB), "same"),
		);
		const graph = knowledgeGraph(map, links.links);
		const topicEdge = graph.edges.find((e) => pair(e.from, e.to) === pair(fixed.tA, fixed.tB))!;
		assert.equal(topicEdge.kind, "link");
		assert.equal(topicEdge.relation, "related");
		assert.equal(graph.edges.filter((e) => pair(e.from, e.to) === pair(fixed.iA, fixed.iB)).length, 1, "one edge for an auto pair that is also linked");
		assert.equal(graph.edges.find((e) => pair(e.from, e.to) === pair(fixed.iA, fixed.iB))!.relation, "same");
		assert.ok(!graph.edges.some((e) => e.from === "gone" || e.to === "gone"));
		assert.ok(graph.edges.some((e) => e.kind === "tree"), "tree edges are still marked");
		assert.ok(graph.edges.some((e) => e.kind === "auto"), "the other auto interconnections are still marked");
		assert.deepEqual(knowledgeGraph(map).edges.filter((e) => e.kind === "link"), [], "no links means no link edges");
	});
});

describe("index.md links section", () => {
	it("prints one line per link after the subjects, and no section when there are no links", async () => {
		const lib = fixture();
		const links = file(
			link("1", ep("topic", lib.tA), ep("topic", lib.tB), "same"),
			link("2", ep("idea", lib.iA), ep("idea", lib.iB), "related"),
		);
		const summarise = async () => ({ summary: "", outline: [] });
		const withLinks = await updateLibraryIndex(lib, {}, () => [], summarise, () => NOW.toISOString(), undefined, undefined, links);
		const md = renderIndexMarkdown(withLinks.index);
		assert.match(md, /^## Links$/m);
		assert.ok(md.indexOf("## Physics") < md.indexOf("## Links"), "links come after the subjects");
		assert.match(md, /- Physics › Motion → Mathematics › Calculus \(same\)/);
		assert.match(md, /- Physics › Velocity → Mathematics › Velocity \(related\)/);
		const without = await updateLibraryIndex(lib, {}, () => [], summarise, () => NOW.toISOString());
		assert.ok(!renderIndexMarkdown(without.index).includes("## Links"));
	});
});

describe("board with a `same` link", () => {
	it("shows the peer topic's mastery and due on an otherwise empty linked topic", () => {
		const lib = fixture();
		const peerCard = (id: string): Card => ({
			id, q: id, a: id, group: "Calculus", createdBy: "agent",
			createdAt: at(30), updatedAt: at(20),
			schedule: { ...createSchedule(at(30)), stability: 10, due: at(1), last_review: at(20) },
			reviews: [],
		});
		const tiles = buildSubjectBoard(
			{ subjectId: lib.sA, library: lib, cards: [peerCard("c1")], chats: [], now: NOW },
			file(link("1", ep("topic", lib.tA), ep("topic", lib.tB))).links,
		);
		const empty = tiles.find((t) => t.topicId === lib.tA)!;
		assert.equal(empty.mastery, 100, "the peer's single mastered card is merged in");
		assert.equal(empty.due, 1);
		assert.equal(buildSubjectBoard({ subjectId: lib.sA, library: lib, cards: [peerCard("c1")], chats: [], now: NOW }).find((t) => t.topicId === lib.tA)!.mastery, null, "no links → no merge");
	});
});

describe("shared-card union", () => {
	it("dedupes peer cards by id and orders weakest first", () => {
		const links = file(link("1", ep("topic", "t1"), ep("topic", "t2")), link("2", ep("topic", "t1"), ep("topic", "t3"), "related"));
		const card = (id: string, reviews: Card["reviews"] = []): Card => ({
			id, q: id, a: id, group: "Peer", createdBy: "agent", createdAt: at(30), updatedAt: at(20),
			schedule: { ...createSchedule(at(30)), due: at(-1) }, reviews,
		});
		const c1 = card("c1"), c2 = card("c2", [{ at: at(1), rating: 4 }]);
		const merged = unionSharedCards(links.links, "t1", {
			t1: [card("local")],
			t2: [c1, c2, c1],
			t3: [card("related-only")],
		});
		assert.deepEqual(merged.map((c) => c.id), ["c1", "c2"], "deduped by id; related and own topics never join");
	});
});
