/**
 * 01-T162 — cross-subject links: defensive parse, dedupe/relations, `same` groups,
 * merged progress/cards/notes, suggestions, read helpers, and the own-file store.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	addLink, alsoInLines, emptyLinks, endpointKey, graphLinkEdges, linksFor, mergedProgress, pairKey, parseLinks,
	pruneLinks, removeLink, renderLinkSection, sameGroup, setRelation, sharedCardIds, sharedNoteIds,
	suggestSameLinks, validateLink, type LinkEndpoint, type LinkKind, type LinkRelation, type LinksFile, type StudyLink,
} from "../src/core/study/links.ts";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";
import { addIdea } from "../src/core/study/ideas.ts";
import { createStudyStore } from "../src/store/study.ts";
import { createStudyService } from "../src/server/study.ts";

const ep = (kind: LinkKind, id: string): LinkEndpoint => ({ kind, id });
const link = (id: string, a: LinkEndpoint, b: LinkEndpoint, relation: LinkRelation = "same"): StudyLink => ({ id, a, b, relation });
const file = (...links: StudyLink[]): LinksFile => ({ version: 1, links });

function fixture(): Library & { sA: string; sB: string; tA: string; tB: string; iA: string; iB: string } {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Physics"); lib = a.library;
	const ta = createTopic(lib, a.subject.id, "Motion"); lib = ta.library;
	lib = addIdea(lib, { subjectId: a.subject.id, topicId: ta.topic.id }, { name: "Velocity", summary: "Rate of change of position." });
	const b = createSubject(lib, "Mathematics"); lib = b.library;
	const tb = createTopic(lib, b.subject.id, "Calculus"); lib = tb.library;
	lib = addIdea(lib, { subjectId: b.subject.id, topicId: tb.topic.id }, { name: "Derivative", summary: "Instantaneous rate of change." });
	return {
		...lib,
		sA: a.subject.id, sB: b.subject.id, tA: ta.topic.id, tB: tb.topic.id,
		iA: lib.topics.find((t) => t.id === ta.topic.id)!.ideas![0]!.id,
		iB: lib.topics.find((t) => t.id === tb.topic.id)!.ideas![0]!.id,
	};
}

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("parseLinks", () => {
	it("bad JSON, wrong version and a missing array read as empty; a valid file round-trips", () => {
		assert.deepEqual(parseLinks("not json"), emptyLinks());
		assert.deepEqual(parseLinks('{"version":2,"links":[]}'), emptyLinks());
		assert.deepEqual(parseLinks('{"version":1}'), emptyLinks());
		assert.deepEqual(parseLinks(null), emptyLinks());
		const valid = file(link("l1", ep("topic", "t1"), ep("idea", "i1"), "related"));
		assert.deepEqual(parseLinks(JSON.stringify(valid)), valid);
		assert.deepEqual(parseLinks(valid), valid);
		// bad entries are skipped, never fatal
		assert.deepEqual(parseLinks({ version: 1, links: [null, { id: "x" }, valid.links[0]] }), valid);
	});
});

describe("link mutations", () => {
	it("pairKey is order independent and endpointKey is namespaced", () => {
		const a = ep("topic", "t1"), b = ep("idea", "i1");
		assert.equal(pairKey(a, b), pairKey(b, a));
		assert.equal(endpointKey(a), "topic:t1");
	});

	it("add dedupes pairs (keeping the existing id), remove and set-relation work", () => {
		const lib = fixture();
		const raw = { a: ep("topic", lib.tA), b: ep("idea", lib.iB), relation: "related" };
		const created = validateLink(lib, raw, () => ({ id: "l1", at: "2026-01-01T00:00:00.000Z" }));
		assert.equal(created.id, "l1");
		const added = addLink(emptyLinks(), created);
		assert.equal(added.link.id, "l1");
		assert.equal(added.links.links.length, 1);
		const duplicate = addLink(added.links, { ...created, id: "different" });
		assert.equal(duplicate.link.id, "l1", "the existing link is returned");
		assert.equal(duplicate.links, added.links, "a duplicate is a no-op");
		const changed = setRelation(added.links, "l1", "same");
		assert.equal(changed.link.relation, "same");
		assert.equal(changed.links.links[0]!.relation, "same");
		assert.equal(removeLink(changed.links, "l1").links.length, 0);
		assert.throws(() => setRelation(changed.links, "missing", "related"));
		assert.throws(() => setRelation(changed.links, "l1", "other" as LinkRelation));
	});

	it("rejects self-links and unresolved ids; accepts a link within one subject", () => {
		const lib = fixture();
		const self = ep("topic", lib.tA);
		assert.throws(() => validateLink(lib, { a: self, b: self, relation: "same" }), /itself/);
		assert.throws(() => validateLink(lib, { a: self, b: ep("idea", "does-not-exist"), relation: "same" }), /no longer exists/);
		assert.throws(() => validateLink(lib, { a: self, b: ep("idea", lib.iB), relation: "other" }), /Relation/);
		const within = validateLink(lib, { a: ep("topic", lib.tA), b: ep("idea", lib.iA), relation: "related" });
		assert.equal(within.a.id, lib.tA);
		assert.equal(within.b.id, lib.iA);
	});

	it("linksFor finds both sides of an endpoint", () => {
		const lib = fixture();
		const a = ep("topic", lib.tA);
		const links = file(link("1", a, ep("idea", lib.iB)), link("2", ep("idea", lib.iA), ep("topic", lib.tB)), link("3", ep("topic", lib.tB), ep("idea", lib.iB)));
		assert.deepEqual(linksFor(links, a).map((l) => l.id), ["1"]);
		assert.deepEqual(linksFor(links, ep("idea", lib.iB)).map((l) => l.id), ["1", "3"]);
	});
});

describe("same groups and merged data", () => {
	it("transitive `same` links merge; `related` links isolate, including mixed relations", () => {
		const lib = fixture();
		const links = file(
			link("1", ep("topic", lib.tA), ep("idea", lib.iB)),
			link("2", ep("idea", lib.iB), ep("topic", lib.tB)),
			link("3", ep("topic", lib.tA), ep("idea", lib.iA), "related"),
			link("4", ep("idea", lib.iA), ep("topic", lib.tB), "related"),
		);
		assert.deepEqual(new Set(sameGroup(links, lib.tA)), new Set([lib.tA, lib.iB, lib.tB]));
		assert.deepEqual(sameGroup(links, lib.iA), [lib.iA], "related never joins a group");
		assert.deepEqual(sameGroup(file(), lib.iA), [lib.iA], "self is always included");
	});

	it("mergedProgress sums counts, takes the newest date and derives mastery; no cards → null", () => {
		const lib = fixture();
		const links = file(link("1", ep("topic", lib.tA), ep("idea", lib.iB)));
		const byId = {
			[lib.tA]: { total: 10, mastered: 5, due: 2, lastStudied: "2026-01-02T00:00:00.000Z" },
			[lib.iB]: { total: 10, mastered: 5, due: 3, lastStudied: "2026-03-01T00:00:00.000Z" },
			[lib.tB]: { total: 99, mastered: 99, due: 99, lastStudied: "2026-12-31T00:00:00.000Z" },
		};
		assert.deepEqual(mergedProgress(links, lib.tA, byId), { total: 20, mastered: 10, due: 5, lastStudied: "2026-03-01T00:00:00.000Z", mastery: 50 });
		assert.deepEqual(mergedProgress(links, lib.tA, {}), { total: 0, mastered: 0, due: 0, lastStudied: null, mastery: null });
	});

	it("sharedCardIds and sharedNoteIds dedupe and keep stable group order", () => {
		const lib = fixture();
		const links = file(link("1", ep("topic", lib.tA), ep("idea", lib.iB)));
		const cards = { [lib.tA]: ["c1", "c2", "c1"], [lib.iB]: ["c2", "c3"] };
		const notes = { [lib.tA]: ["n1", "n2"], [lib.iB]: ["n2", "n3", "n1"] };
		assert.deepEqual(sharedCardIds(links, lib.tA, cards), ["c1", "c2", "c3"]);
		assert.deepEqual(sharedNoteIds(links, lib.tA, notes), ["n1", "n2", "n3"]);
	});
});

describe("suggestSameLinks", () => {
	const pairLib = (names: Array<[string, string]>, summaries: Array<[string, string]> = []): { lib: Library; ids: string[] } => {
		let lib = emptyLibrary();
		const ids: string[] = [];
		for (let i = 0; i < names.length; i++) {
			const s = createSubject(lib, `Subject ${i}`); lib = s.library;
			lib = addIdea(lib, { subjectId: s.subject.id }, { name: names[i]![1], summary: summaries[i]?.[1] ?? "" });
			ids.push(lib.subjects.find((x) => x.id === s.subject.id)!.ideas![0]!.id);
		}
		return { lib, ids };
	};

	it("finds an exact name (reason 'same name') and a similar name+summary above threshold", () => {
		const exact = pairLib([["0", "Photosynthesis"], ["1", "photosynthesis!"]]);
		const found = suggestSameLinks(exact.lib, []);
		assert.equal(found.length, 1);
		assert.equal(found[0]!.reason, "same name");
		assert.equal(found[0]!.score, 1);
		const similar = pairLib(
			[["0", "alpha beta gamma delta"], ["1", "alpha beta gamma delta extra"]],
			[["0", "one two three four"], ["1", "one two three"]],
		);
		const suggested = suggestSameLinks(similar.lib, []);
		assert.equal(suggested.length, 1);
		assert.equal(suggested[0]!.reason, "similar name and summary");
		assert.equal(suggested[0]!.score, 0.775);
	});

	it("excludes below-threshold pairs and pairs already linked", () => {
		const weak = pairLib(
			[["0", "alpha beta"], ["1", "completely unrelated"]],
			[["0", "a b c d"], ["1", "x y z"]],
		);
		assert.deepEqual(suggestSameLinks(weak.lib, []), []);
		const exact = pairLib([["0", "Photosynthesis"], ["1", "Photosynthesis"]]);
		assert.equal(suggestSameLinks(exact.lib, []).length, 1);
		const linked = file(link("1", ep("idea", exact.ids[0]!), ep("idea", exact.ids[1]!)));
		assert.deepEqual(suggestSameLinks(exact.lib, linked), []);
	});

	it("caps suggestions at 8 and sorts by score then pairKey", () => {
		const many = pairLib(Array.from({ length: 10 }, (_, i) => [`${i}`, "Same name"]));
		const suggestions = suggestSameLinks(many.lib, []);
		assert.equal(suggestions.length, 8);
		assert.ok(suggestions.every((s) => s.score === 1));
		const keys = suggestions.map((s) => pairKey(s.a, s.b));
		assert.deepEqual(keys, [...keys].sort());
	});
});

describe("read helpers", () => {
	it("alsoInLines gives short subject/name/relation lines, at most 3; renderLinkSection has one line per link", () => {
		const lib = fixture();
		const a = ep("topic", lib.tA);
		const links = file(
			link("1", a, ep("topic", lib.tB), "same"),
			link("2", ep("idea", lib.iA), a, "related"),
			link("3", a, ep("idea", lib.iB)),
			link("4", a, ep("topic", lib.tB), "related"),
		);
		const lines = alsoInLines(lib, links, a);
		assert.equal(lines.length, 3);
		assert.deepEqual(lines[0], { subjectName: "Mathematics", nodeName: "Calculus", relation: "same", href: `/subjects/${lib.sB}/${lib.tB}` });
		assert.equal(lines[1]!.nodeName, "Velocity");
		assert.equal(lines[2]!.relation, "same");
		const rendered = renderLinkSection(lib, links);
		assert.equal(rendered.split("\n").filter((line) => line.startsWith("- ")).length, 4);
	});

	it("graphLinkEdges resolves ids and skips links with a dangling endpoint", () => {
		const lib = fixture();
		const links = file(
			link("1", ep("topic", lib.tA), ep("idea", lib.iB), "related"),
			link("2", ep("topic", lib.tA), ep("idea", "gone")),
		);
		assert.deepEqual(graphLinkEdges(links, lib), [{ from: lib.tA, to: lib.iB, relation: "related" }]);
	});
});

describe("store and service", () => {
	it("writeLinks → readLinks round-trips in its own file; corrupt JSON reads as empty", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-links-"));
		roots.push(root);
		let announced = 0;
		const store = createStudyStore(root, () => { announced++; });
		const links = file(link("1", ep("topic", "t1"), ep("idea", "i1")));
		assert.deepEqual(store.readLinks(), emptyLinks());
		store.writeLinks(links);
		assert.deepEqual(store.readLinks(), links);
		assert.equal(announced, 1);
		assert.equal(fs.readFileSync(store.linksFile(), "utf8").includes('"version": 1'), true);
		fs.writeFileSync(store.linksFile(), "{ broken");
		assert.deepEqual(store.readLinks(), emptyLinks());
	});

	it("the service rejects unknown ids and prunes links when a topic or idea is deleted", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-links-service-"));
		roots.push(root);
		const store = createStudyStore(root);
		const lib = fixture();
		store.writeLibrary(lib);
		const pdf = { pageCount: async () => 1, texts: async () => [], render: async () => [] };
		const service = createStudyService(store, pdf);
		assert.throws(() => service.addLink({ a: ep("topic", lib.tA), b: ep("idea", "missing"), relation: "same" }), /no longer exists/);
		const added = service.addLink({ a: ep("topic", lib.tA), b: ep("idea", lib.iB), relation: "same" });
		assert.equal(added.links.length, 1);
		assert.equal(added.link.id, `link_${pairKey(ep("idea", lib.iB), ep("topic", lib.tA))}`);
		service.deleteTopic(lib.tB);
		assert.deepEqual(service.links().links, [], "the link to the deleted topic's idea is pruned");
		assert.deepEqual(store.readLinks(), emptyLinks(), "stored JSON has no dangling ids");
	});

	it("pruneLinks drops links whose endpoint was removed", () => {
		const lib = fixture();
		const links = file(link("1", ep("topic", lib.tA), ep("idea", lib.iB)), link("2", ep("topic", "gone"), ep("idea", lib.iA)));
		assert.deepEqual(pruneLinks(links, lib), file(links.links[0]!));
	});
});
