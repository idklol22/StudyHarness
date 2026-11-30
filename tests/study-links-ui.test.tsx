/**
 * 02-T163 (UI): the "Also in" line on the two detail cards and under an idea row.
 * linkedom + static markup only; no jsdom, no browser.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ServerEventsProvider } from "../components/server-events";
import { IdeaCard, TopicCard, primeStudyMap } from "../components/study/idea-card";
import { IdeasSection } from "../components/study/suggestions-card";
import { primeStudyLinks } from "../components/study/use-study-links";
import { addIdea } from "../src/core/study/ideas.ts";
import { type StudyLink } from "../src/core/study/links.ts";
import { type StudyMap } from "../src/core/study/map.ts";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";

const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
const render = (node: React.ReactElement) => renderToStaticMarkup(<ServerEventsProvider connect={connect}>{node}</ServerEventsProvider>);
const doc = (html: string) => parseHTML(`<html><body>${html}</body></html>`).document;

const map: StudyMap = {
	subjects: [
		{ id: "s1", name: "Physics", href: "/subjects/s1", topics: [{ id: "t1", name: "Motion", href: "/subjects/s1/t1", ideas: [{ id: "i1", name: "Velocity", summary: "", files: [], chats: [] }], chats: [] }], ideas: [] },
		{ id: "s2", name: "Mathematics", href: "/subjects/s2", topics: [{ id: "t2", name: "Calculus", href: "/subjects/s2/t2", ideas: [{ id: "i2", name: "Derivative", summary: "", files: [], chats: [] }], chats: [] }], ideas: [] },
	],
	links: [],
};
const links: StudyLink[] = [
	{ id: "1", a: { kind: "idea", id: "i1" }, b: { kind: "idea", id: "i2" }, relation: "same" },
	{ id: "2", a: { kind: "topic", id: "t1" }, b: { kind: "topic", id: "t2" }, relation: "related" },
];

function library(): Library {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Physics"); lib = a.library;
	const ta = createTopic(lib, a.subject.id, "Motion"); lib = ta.library;
	lib = addIdea(lib, { subjectId: a.subject.id, topicId: ta.topic.id }, { name: "Velocity", summary: "Rate of change." });
	const b = createSubject(lib, "Mathematics"); lib = b.library;
	const tb = createTopic(lib, b.subject.id, "Calculus"); lib = tb.library;
	lib = addIdea(lib, { subjectId: b.subject.id, topicId: tb.topic.id }, { name: "Derivative", summary: "Instantaneous rate." });
	return lib;
}

const seed = (list: StudyLink[]) => { primeStudyMap(map); primeStudyLinks(list); };
/** IdeasSection resolves endpoints through the passed Library, whose ids are generated. */
const seedForLibrary = (lib: Library, relation: "same" | "related" = "related") => {
	const mine = lib.topics.find((t) => t.name === "Motion")!.ideas![0]!.id;
	const peer = lib.topics.find((t) => t.name === "Calculus")!.ideas![0]!.id;
	primeStudyLinks([{ id: "1", a: { kind: "idea", id: mine }, b: { kind: "idea", id: peer }, relation }]);
};

describe("Also in on the detail cards", () => {
	it("IdeaCard renders the same-relation line with an ordinary link", () => {
		seed(links);
		const html = render(<IdeaCard picked={{ idea: map.subjects[0]!.topics[0]!.ideas[0]!, subject: map.subjects[0]!, topic: map.subjects[0]!.topics[0]! }} onClose={() => {}} />);
		const d = doc(html);
		assert.ok(d.querySelector('[data-testid="map-idea-card"]'));
		const line = d.querySelector('[data-testid="also-in-line"]')!;
		assert.equal(line.getAttribute("data-relation"), "same");
		assert.match(line.textContent ?? "", /Also in: Mathematics › Derivative · same/);
		const anchor = line.querySelector("a")!;
		assert.equal(anchor.getAttribute("href"), "/subjects/s2");
		assert.match(anchor.className, /hover:underline/);
		// Directly under the breadcrumb, above the title.
		assert.ok(html.indexOf("Also in:") < html.indexOf("Velocity</div>"));
	});

	it("TopicCard renders the related-relation line with a hollow dot", () => {
		seed(links);
		const html = render(<TopicCard picked={{ topic: map.subjects[0]!.topics[0]!, subject: map.subjects[0]! }} onClose={() => {}} />);
		const d = doc(html);
		const line = d.querySelector('[data-testid="also-in-line"]')!;
		assert.equal(line.getAttribute("data-relation"), "related");
		assert.match(line.textContent ?? "", /Also in: Mathematics › Calculus · related/);
		assert.match(html, /border border-muted-foreground/);
	});

	it("no links (or a fetch that resolved empty) renders no line at all", () => {
		seed([]);
		const idea = render(<IdeaCard picked={{ idea: map.subjects[0]!.topics[0]!.ideas[0]!, subject: map.subjects[0]!, topic: map.subjects[0]!.topics[0]! }} onClose={() => {}} />);
		const topic = render(<TopicCard picked={{ topic: map.subjects[0]!.topics[0]!, subject: map.subjects[0]! }} onClose={() => {}} />);
		assert.ok(!idea.includes("Also in"));
		assert.ok(!topic.includes("Also in"));
	});
});

describe("Also in under an idea row", () => {
	it("IdeasSection adds a second, indented line without moving the edit/remove buttons", () => {
		const lib = library();
		seedForLibrary(lib);
		const html = render(<IdeasSection library={lib} subjectId={lib.subjects[0]!.id} topicId={lib.topics[0]!.id} chatTitles={new Map()} act={async () => {}} />);
		const d = doc(html);
		assert.ok(d.querySelector('[data-testid="ideas-section"]'));
		const line = d.querySelector('[data-testid="also-in-line"]')!;
		assert.match(line.textContent ?? "", /Also in: Mathematics › Derivative · related/);
		assert.match(html, /ml-3\.5 mt-1/);
		assert.ok(d.querySelector('[aria-label="Edit Velocity"]'));
		assert.ok(d.querySelector('[aria-label="Remove Velocity"]'));
	});

	it("with no links the idea row has no Also in text", () => {
		seed([]);
		const lib = library();
		const html = render(<IdeasSection library={lib} subjectId={lib.subjects[0]!.id} topicId={lib.topics[0]!.id} chatTitles={new Map()} act={async () => {}} />);
		assert.ok(!html.includes("Also in"));
	});
});
