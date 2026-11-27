/**
 * Pure tests for semantic idea visibility (components/study/subject-map-visibility.ts).
 * No DOM, no canvas, no React — just the visibility/cap decisions.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	IDEA_CAP_PER_TOPIC,
	IDEA_REVEAL_ZOOM,
	visibleGraph,
	type VisibilityLink,
	type VisibilityNode,
	type VisibilityOpts,
	type VisibilityViewport,
} from "../components/study/subject-map-visibility.ts";
import { IDEA_LABEL_ZOOM } from "../components/study/subject-map-graph.ts";

function subject(id = "s"): VisibilityNode {
	return { id, kind: "subject", x: 0, y: 0, r: 34 };
}
function topic(id = "t", parent = "s"): VisibilityNode {
	return { id, kind: "topic", parentId: parent, x: 100, y: 0, r: 18 };
}
function idea(id: string, parent = "t", x = 150, y = 0): VisibilityNode {
	return { id, kind: "idea", parentId: parent, x, y, r: 7 };
}
function links(ts: string[]): VisibilityLink[] {
	const out: VisibilityLink[] = [{ id: "hub", from: "s", to: ts[0]!, kind: "hub" }];
	for (const t of ts) out.push({ id: `leaf:${t}`, from: t, to: `${t}-i0`, kind: "leaf" });
	return out;
}
function opts(partial: Partial<VisibilityOpts> = {}): VisibilityOpts {
	return {
		expanded: new Set(),
		expandedAll: new Set(),
		focusIds: new Set(),
		zoom: 1,
		...partial,
	};
}

describe("visibleGraph — hubs", () => {
	it("always shows subjects and topics, hides all ideas by default", () => {
		const nodes = [subject(), topic(), idea("t-i0")];
		const v = visibleGraph(nodes, links(["t"]), opts());
		assert.deepEqual([...v.nodeIds], ["s", "t"]);
		assert.deepEqual([...v.linkIds], ["hub"]); // the leaf link's idea is hidden
		assert.deepEqual(v.more, []);
	});
});

describe("visibleGraph — expansion", () => {
	it("shows only the expanded topic's ideas", () => {
		const nodes = [subject(), topic("t1"), topic("t2"), idea("t1-i0", "t1"), idea("t2-i0", "t2")];
		const v = visibleGraph(nodes, [], opts({ expanded: new Set(["t1"]) }));
		assert.ok(v.nodeIds.has("t1-i0"));
		assert.equal(v.nodeIds.has("t2-i0"), false);
	});

	it("expandedAll lifts the cap and removes the chip", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: IDEA_CAP_PER_TOPIC + 3 }, (_, i) => idea(`t-i${i}`, "t"))];
		const capped = visibleGraph(nodes, [], opts({ expanded: new Set(["t"]) }));
		assert.equal(capped.more.length, 1);
		assert.equal(capped.more[0]!.count, 3);
		const all = visibleGraph(nodes, [], opts({ expandedAll: new Set(["t"]) }));
		assert.equal(all.more.length, 0);
		assert.equal([...all.nodeIds].filter((id) => id.startsWith("t-i")).length, IDEA_CAP_PER_TOPIC + 3);
	});
});

describe("visibleGraph — focus", () => {
	it("shows the focused idea and its sibling ideas when the topic is focused", () => {
		const nodes = [subject(), topic(), idea("t-i0"), idea("t-i1"), idea("other-i0", "other")];
		const onIdea = visibleGraph(nodes, [], opts({ focusIds: new Set(["t-i1", "t"]) }));
		assert.ok(onIdea.nodeIds.has("t-i1"));
		assert.ok(onIdea.nodeIds.has("t-i0")); // whole topic revealed by focused idea's parent
		const onTopic = visibleGraph(nodes, [], opts({ focusIds: new Set(["t"]) }));
		assert.ok(onTopic.nodeIds.has("t-i0") && onTopic.nodeIds.has("t-i1"));
		assert.equal(onTopic.nodeIds.has("other-i0"), false);
	});
});

describe("visibleGraph — zoom", () => {
	const wide: VisibilityViewport = { x: [-1000, 1000], y: [-1000, 1000] };
	it("reveals topics whose centre is inside the viewport at the zoom threshold", () => {
		const nodes = [
			subject(),
			{ ...topic("in"), x: 50 },
			{ ...topic("out"), x: 5000 },
			idea("in-i0", "in", 50),
			idea("out-i0", "out", 5000),
		];
		const v = visibleGraph(nodes, [], opts({ zoom: IDEA_REVEAL_ZOOM, viewport: wide }));
		assert.ok(v.nodeIds.has("in-i0"));
		assert.equal(v.nodeIds.has("out-i0"), false);
	});

	it("keeps off-screen ideas hidden when zoomed", () => {
		const t = { ...topic(), x: 5000 };
		const nodes = [subject(), t, idea("t-i0", "t", 5000)];
		const v = visibleGraph(nodes, [], opts({ zoom: IDEA_REVEAL_ZOOM, viewport: wide }));
		assert.equal(v.nodeIds.has("t-i0"), false);
	});

	it("never reveals on zoom below IDEA_REVEAL_ZOOM", () => {
		const nodes = [subject(), topic(), idea("t-i0")];
		const v = visibleGraph(nodes, [], opts({ zoom: IDEA_REVEAL_ZOOM - 0.01, viewport: wide }));
		assert.equal(v.nodeIds.has("t-i0"), false);
	});

	it("IDEA_REVEAL_ZOOM equals IDEA_LABEL_ZOOM", () => {
		assert.equal(IDEA_REVEAL_ZOOM, IDEA_LABEL_ZOOM);
	});
});

describe("visibleGraph — cap and chips", () => {
	it("caps at 6, keeps the first ideas in layout order and positions the chip", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t"))];
		const v = visibleGraph(nodes, [], opts({ expanded: new Set(["t"]) }));
		const kept = [...v.nodeIds].filter((id) => id.startsWith("t-i"));
		assert.deepEqual(kept, Array.from({ length: IDEA_CAP_PER_TOPIC }, (_, i) => `t-i${i}`));
		assert.deepEqual(v.more, [{ topicId: "t", label: "+3 more", count: 3, x: 100, y: 18 + 26 }]);
	});

	it("always keeps the single focused idea even past the cap", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t"))];
		const v = visibleGraph(nodes, [], opts({ expanded: new Set(["t"]), focusIdeaId: "t-i8" }));
		assert.ok(v.nodeIds.has("t-i8"));
		// Only the last 2 are hidden now (first 6 + focused = 7 of 9).
		assert.equal(v.more[0]!.count, 2);
	});

	it("caps ideas even when hover expands focus to the whole neighbourhood", () => {
		// focusFor() returns the hovered node plus *all* its neighbours. When the
		// hovered node is a topic that set includes every idea — it must still cap.
		const ideas = Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t"));
		const neighbours = new Set(["s", "t", ...ideas.map((i) => i.id)]);
		const v = visibleGraph([subject(), topic(), ...ideas], [], opts({ focusIds: neighbours }));
		assert.deepEqual([...v.nodeIds].filter((id) => id.startsWith("t-i")),
			Array.from({ length: IDEA_CAP_PER_TOPIC }, (_, i) => `t-i${i}`));
		assert.deepEqual(v.more, [{ topicId: "t", label: "+3 more", count: 3, x: 100, y: 44 }]);
	});

	it("the neighbourhood reveals a topic but only its hovered idea skips the cap", () => {
		const ideas = Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t"));
		const neighbours = new Set(["s", "t", ...ideas.map((i) => i.id)]);
		const v = visibleGraph([subject(), topic(), ...ideas], [], opts({ focusIds: neighbours, focusIdeaId: "t-i8" }));
		assert.ok(v.nodeIds.has("t-i8"));
		assert.equal(v.more[0]!.count, 2);
	});

	it("expandedAll lifts the cap and removes the chip", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t"))];
		const v = visibleGraph(nodes, [], opts({ expandedAll: new Set(["t"]) }));
		assert.equal([...v.nodeIds].filter((id) => id.startsWith("t-i")).length, 9);
		assert.deepEqual(v.more, []);
	});

	it("produces one chip per capped topic, in topic input order", () => {
		const nodes = [
			subject(), topic("t1"), topic("t2"),
			...Array.from({ length: 7 }, (_, i) => idea(`t1-i${i}`, "t1")),
			...Array.from({ length: 8 }, (_, i) => idea(`t2-i${i}`, "t2")),
		];
		const v = visibleGraph(nodes, [], opts({ expanded: new Set(["t1", "t2"]) }));
		assert.deepEqual(v.more.map((c) => [c.topicId, c.count]), [["t1", 1], ["t2", 2]]);
	});
});

describe("visibleGraph — links", () => {
	it("keeps a link only when both endpoints are visible (leaf needs its idea)", () => {
		const nodes = [subject(), { ...subject("s2"), x: 300 }, topic(), idea("t-i0")];
		const all = [
			{ id: "hub", from: "s", to: "t", kind: "hub" as const },
			{ id: "leaf", from: "t", to: "t-i0", kind: "leaf" as const },
			{ id: "cross", from: "s", to: "s2", kind: "cross" as const },
			{ id: "ghost", from: "t", to: "missing", kind: "leaf" as const },
		];
		const hidden = visibleGraph(nodes, all, opts());
		assert.deepEqual([...hidden.linkIds], ["hub", "cross"]); // cross between two hubs stays
		const shown = visibleGraph(nodes, all, opts({ expanded: new Set(["t"]) }));
		assert.ok(shown.linkIds.has("leaf"));
		assert.equal(shown.linkIds.has("ghost"), false);
	});

	it("does not show a link whose idea is held back by the cap", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: 8 }, (_, i) => idea(`t-i${i}`, "t"))];
		const ls: VisibilityLink[] = Array.from({ length: 8 }, (_, i) => ({ id: `leaf${i}`, from: "t", to: `t-i${i}`, kind: "leaf" }));
		const v = visibleGraph(nodes, ls, opts({ expanded: new Set(["t"]) }));
		for (let i = 0; i < IDEA_CAP_PER_TOPIC; i++) assert.ok(v.linkIds.has(`leaf${i}`));
		assert.equal(v.linkIds.has("leaf7"), false);
	});
});

describe("visibleGraph — focusReveals false (subject-page click cannot reveal)", () => {
	it("focus/hover cannot reveal ideas, while expanded and expandedAll still can", () => {
		const nodes = [
			subject(), topic(),
			...Array.from({ length: 9 }, (_, i) => idea(`t-i${i}`, "t")),
			{ ...idea("loose", "unparented"), parentId: undefined },
		];
		const neighbours = new Set(["s", "t", "loose", ...nodes.filter((n) => n.id.startsWith("t-i")).map((n) => n.id)]);
		const focusOpts = { focusIds: neighbours, focusIdeaId: "t-i8" };

		// Default (true) reveals via focus, exactly as before.
		const withFocus = visibleGraph(nodes, [], opts(focusOpts));
		assert.ok(withFocus.nodeIds.has("loose"));
		assert.ok(withFocus.nodeIds.has("t-i8"));

		// With the flag false, focus is ignored: identical to empty focus options.
		const suppressed = visibleGraph(nodes, [], opts({ ...focusOpts, focusReveals: false }));
		const plain = visibleGraph(nodes, [], opts());
		assert.deepEqual([...suppressed.nodeIds].sort(), [...plain.nodeIds].sort());
		assert.deepEqual([...suppressed.linkIds].sort(), [...plain.linkIds].sort());
		assert.deepEqual(suppressed.more, plain.more);
		assert.equal(suppressed.nodeIds.has("loose"), false);
		assert.equal(suppressed.nodeIds.has("t-i8"), false);

		// Expansion still reveals (and the cap still applies) with the flag false.
		const expanded = visibleGraph(nodes, [], opts({ expanded: new Set(["t"]), focusReveals: false }));
		assert.equal([...expanded.nodeIds].filter((id) => id.startsWith("t-i")).length, IDEA_CAP_PER_TOPIC);
		const lifted = visibleGraph(nodes, [], opts({ expandedAll: new Set(["t"]), focusReveals: false }));
		assert.equal([...lifted.nodeIds].filter((id) => id.startsWith("t-i")).length, 9);
		assert.deepEqual(lifted.more, []);
	});
});

describe("visibleGraph — determinism", () => {
	it("is a pure function of its inputs (repeated calls agree)", () => {
		const nodes = [subject(), topic(), ...Array.from({ length: 8 }, (_, i) => idea(`t-i${i}`, "t"))];
		const ls = links(["t"]);
		const o = opts({ expanded: new Set(["t"]), focusIdeaId: "t-i7" });
		const a = visibleGraph(nodes, ls, o);
		const b = visibleGraph(nodes, ls, o);
		assert.deepEqual([...a.nodeIds], [...b.nodeIds]);
		assert.deepEqual([...a.linkIds], [...b.linkIds]);
		assert.deepEqual(a.more, b.more);
		assert.equal(a.nodeIds.has("t-i7"), true);
	});
});
