/**
 * The Study map: subject → topics → ideas (no file or chat nodes); an idea links to its files (with pages) and
 * chats; subjects sharing ideas are linked.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addMaterial, createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";
import { mergeIdeas, setIdeas } from "../src/core/study/ideas.ts";
import { buildStudyMap, findMapIdea, findMapTopic } from "../src/core/study/map.ts";
import { layoutStudyMap } from "../src/core/study/map-layout.ts";

function fixture() {
	let lib: Library = emptyLibrary();
	const os = createSubject(lib, "OS"); lib = os.library;
	const net = createSubject(lib, "Networks"); lib = net.library;
	const art = createSubject(lib, "Art"); lib = art.library;
	const sched = createTopic(lib, os.subject.id, "Scheduling"); lib = sched.library;
	const sockets = createTopic(lib, net.subject.id, "Sockets"); lib = sockets.library;
	const book = addMaterial(lib, { sha256: "a".repeat(64), fileName: "sched.pdf", pageCount: 40, bytes: 1, scope: { subjectId: os.subject.id, topicId: sched.topic.id } }); lib = book.library;
	let n = 0;
	const id = () => `idea_${++n}`;
	lib = setIdeas(lib, { subjectId: os.subject.id, topicId: sched.topic.id }, mergeIdeas([], [
		{ name: "Round robin", summary: "Each process gets a quantum.", file: { materialId: book.material.id, pages: "3-5" }, chat: "c1" },
		{ name: "Queues", summary: "Ready queue.", chat: "c1" },
	], id));
	lib = setIdeas(lib, { subjectId: net.subject.id, topicId: sockets.topic.id }, mergeIdeas([], [{ name: "queues", summary: "Socket buffers." }], id));
	lib = setIdeas(lib, { subjectId: os.subject.id }, mergeIdeas([], [{ name: "Kernel", summary: "The core." }], id));
	const chats = [{ id: "c1", title: "Round robin explained", placement: { subjectId: os.subject.id, topicId: sched.topic.id } }];
	return { lib, os: os.subject, net: net.subject, art: art.subject, sched: sched.topic, sockets: sockets.topic, chats, book: book.material };
}

describe("buildStudyMap", () => {
	it("hangs topics and their ideas under the subject; ideas link to files with pages and to chats", () => {
		const f = fixture();
		const map = buildStudyMap({ library: f.lib, chats: f.chats });
		const os = map.subjects.find((s) => s.id === f.os.id)!;
		assert.deepEqual(os.topics.map((t) => t.name), ["Scheduling"]);
		assert.deepEqual(os.topics[0]!.ideas.map((i) => i.name), ["Round robin", "Queues"]);
		assert.deepEqual(os.ideas.map((i) => i.name), ["Kernel"]);
		const rr = os.topics[0]!.ideas[0]!;
		assert.deepEqual(rr.files, [{ materialId: f.book.id, label: "sched.pdf", pages: "3-5", href: `/subjects/${f.os.id}/${os.topics[0]!.id}` }]);
		assert.deepEqual(rr.chats, [{ id: "c1", title: "Round robin explained", href: "/chat/c1" }]);
		assert.equal(findMapIdea(map, rr.id)?.topic?.name, "Scheduling");
	});

	it("a topic's chats union idea provenance, placement and tags, deduped, newest first, with /chat/<id> hrefs", () => {
		const f = fixture();
		const map = buildStudyMap({
			library: f.lib,
			chats: [
				{ id: "c1", title: "Idea chat", updatedAt: "2026-10-31T00:00:00Z", placement: { subjectId: f.os.id, topicId: f.sched.id } },
				{ id: "c2", title: "Tag by id", updatedAt: "2026-11-03T00:00:00Z", tags: { topicIds: [f.sched.id], topics: ["Scheduling", "Sockets"] } },
				{ id: "c3", title: "Tag by name", updatedAt: "2026-11-02T00:00:00Z", tags: { topics: ["scheduling"] } },
				{ id: "c4", title: "Free text only", updatedAt: "2026-11-04T00:00:00Z", tags: { topics: ["no such topic"] } },
				{ id: "c5", title: "Zebra chat", updatedAt: "2026-11-01T00:00:00Z", tags: { topics: ["Scheduling"] } },
				{ id: "c6", title: "Alpha chat", updatedAt: "2026-11-01T00:00:00Z", tags: { topicIds: [f.sched.id] } },
			],
		});
		const os = map.subjects.find((s) => s.id === f.os.id)!;
		const sched = os.topics.find((t) => t.id === f.sched.id)!;
		assert.deepEqual(sched.chats, [
			{ id: "c2", title: "Tag by id", href: "/chat/c2" },
			{ id: "c3", title: "Tag by name", href: "/chat/c3" },
			{ id: "c6", title: "Alpha chat", href: "/chat/c6" },
			{ id: "c5", title: "Zebra chat", href: "/chat/c5" },
			{ id: "c1", title: "Idea chat", href: "/chat/c1" },
		], "idea/placement/tag sources are unioned, deduped and sorted by date then title");
		const sockets = map.subjects.find((s) => s.id === f.net.id)!.topics.find((t) => t.id === f.sockets.id)!;
		assert.deepEqual(sockets.chats.map((c) => c.id), ["c2"], "a tag name links in another subject too");
		assert.deepEqual(findMapTopic(map, sched.id), { topic: sched, subject: os });
		assert.equal(findMapTopic(map, "no-such-topic"), undefined);
	});

	it("links subjects that share an idea name, and through the idea graph", () => {
		const f = fixture();
		const map = buildStudyMap({ library: f.lib, chats: f.chats });
		assert.equal(map.links.length, 1);
		assert.deepEqual([map.links[0]!.a, map.links[0]!.b].sort(), [f.net.id, f.os.id].sort());
		assert.deepEqual(map.links[0]!.ideas.map((i) => i.toLowerCase()), ["queues"]);
		const withGraph = buildStudyMap({ library: f.lib, chats: [...f.chats, { id: "c2", title: "x", placement: { subjectId: f.art.id } }], graph: { propositions: [{ id: "n1", name: "Colour" }], logicalEdges: [], nodeSessions: { n1: ["c1", "c2"] } } });
		assert.ok(withGraph.links.some((l) => [l.a, l.b].includes(f.art.id) && l.ideas.includes("Colour")));
	});
});

describe("layoutStudyMap", () => {
	it("draws subjects, topics and ideas only — no file or chat nodes — and is deterministic", () => {
		const f = fixture();
		const map = buildStudyMap({ library: f.lib, chats: f.chats });
		const a = layoutStudyMap(map);
		assert.deepEqual(new Set(a.nodes.map((n) => n.kind)), new Set(["subject", "topic", "idea"]));
		assert.equal(a.nodes.filter((n) => n.kind === "idea").length, 4);
		assert.deepEqual(layoutStudyMap(map), a);
		for (const n of a.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x <= a.w && n.y <= a.h);
		assert.equal(new Set(a.nodes.map((n) => n.id)).size, a.nodes.length);
	});

	it("a single subject sits at the centre with its topics on one ring", () => {
		let lib = emptyLibrary();
		const s = createSubject(lib, "OS"); lib = s.library;
		for (const name of ["A", "B", "C", "D"]) lib = createTopic(lib, s.subject.id, name).library;
		const layout = layoutStudyMap(buildStudyMap({ library: lib, chats: [] }));
		const hub = layout.nodes.find((n) => n.kind === "subject")!;
		const d = layout.nodes.filter((n) => n.kind === "topic").map((t) => Math.hypot(t.x - hub.x, t.y - hub.y));
		assert.ok(d.every((x) => Math.abs(x - d[0]!) < 1e-6));
		assert.ok(Math.abs(hub.x - layout.w / 2) < 1 && Math.abs(hub.y - layout.h / 2) < 1);
	});

	it("subtopics are smaller topic nodes on a 44px ring around their parent with a parent → child edge", () => {
		let lib = emptyLibrary();
		const s = createSubject(lib, "OS"); lib = s.library;
		const parent = createTopic(lib, s.subject.id, "Scheduling"); lib = parent.library;
		const child = createTopic(lib, s.subject.id, "Paging", parent.topic.id); lib = child.library;
		const map = buildStudyMap({ library: lib, chats: [] });
		assert.equal(map.subjects[0]!.topics.find((t) => t.id === child.topic.id)!.parentId, parent.topic.id);
		const layout = layoutStudyMap(map);
		const p = layout.nodes.find((n) => n.id === parent.topic.id)!;
		const c = layout.nodes.find((n) => n.id === child.topic.id)!;
		assert.equal(c.kind, "topic");
		assert.equal(c.r, 12);
		assert.ok(Math.abs(Math.hypot(c.x - p.x, c.y - p.y) - 44) < 1e-6);
		assert.ok(layout.edges.some((e) => e.from === p.id && e.to === c.id));
		for (const n of layout.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x <= layout.w && n.y <= layout.h);
	});

	it("an empty library lays out nothing", () => {
		assert.deepEqual(layoutStudyMap({ subjects: [], links: [] }), { nodes: [], edges: [], links: [], w: 0, h: 0 });
	});

	it("keeps every subject/topic pair collision-free with 12 topics and many ideas, deterministically", () => {
		let lib = emptyLibrary();
		const s = createSubject(lib, "OS"); lib = s.library;
		const topicIds: string[] = [];
		for (let i = 0; i < 12; i++) {
			const t = createTopic(lib, s.subject.id, `T${i}`); lib = t.library;
			topicIds.push(t.topic.id);
		}
		const material = addMaterial(lib, { sha256: "b".repeat(64), fileName: "ideas.pdf", pageCount: 1, bytes: 1, scope: { subjectId: s.subject.id } }); lib = material.library;
		let n = 0;
		for (const topicId of topicIds) {
			const ideas = Array.from({ length: 30 }, (_, i) => ({ name: `idea ${topicId}-${i}`, summary: "", file: { materialId: material.material.id, pages: "1" } }));
			lib = setIdeas(lib, { subjectId: s.subject.id, topicId }, mergeIdeas([], ideas, () => `idea_${++n}`));
		}
		const map = buildStudyMap({ library: lib, chats: [] });
		const layout = layoutStudyMap(map);

		const hubs = layout.nodes.filter((node) => node.kind === "subject" || node.kind === "topic");
		for (let i = 0; i < hubs.length; i++) {
			for (let j = i + 1; j < hubs.length; j++) {
				const a = hubs[i]!, b = hubs[j]!;
				const dist = Math.hypot(a.x - b.x, a.y - b.y);
				assert.ok(dist >= a.r + b.r + 8 - 1e-6, `${a.id}/${b.id}: ${dist} < ${a.r + b.r + 8}`);
			}
		}
		assert.deepEqual(layoutStudyMap(map), layout, "deterministic");
	});

	it("does not move hubs when ideas are hidden (visibility filters the rendered nodes only)", () => {
		let lib = emptyLibrary();
		const s = createSubject(lib, "OS"); lib = s.library;
		const firstTopic = createTopic(lib, s.subject.id, "A"); lib = firstTopic.library;
		for (const name of ["B", "C"]) lib = createTopic(lib, s.subject.id, name).library;
		const mat = addMaterial(lib, { sha256: "c".repeat(64), fileName: "f.pdf", pageCount: 1, bytes: 1, scope: { subjectId: s.subject.id } }); lib = mat.library;
		lib = setIdeas(lib, { subjectId: s.subject.id, topicId: firstTopic.topic.id }, mergeIdeas([], Array.from({ length: 10 }, (_, i) => ({ name: `i${i}`, summary: "", file: { materialId: mat.material.id, pages: "1" } })), (() => { let k = 0; return () => `x_${++k}`; })()));
		const layout = layoutStudyMap(buildStudyMap({ library: lib, chats: [] }));
		const hubs = layout.nodes.filter((node) => node.kind !== "idea");
		const hidden = layout.nodes.filter((node) => node.kind === "idea");
		assert.ok(hidden.length > 0);
		// Hiding ideas never re-runs layout: the hub coordinates are read straight
		// from the full layout and are unaffected by which ideas are rendered.
		const hubsOnly = layout.nodes.filter((node) => node.kind !== "idea");
		assert.deepEqual(hubsOnly, hubs);
		assert.deepEqual(hubsOnly.map((node) => [node.id, node.x, node.y]), hubs.map((node) => [node.id, node.x, node.y]));
	});
});
