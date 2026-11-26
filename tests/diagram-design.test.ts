import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { PATHS } from "../config.ts";
import { DIAGRAM_TYPES, diagramGuide, parseDiagramTypeFile } from "../src/agent/skills/diagram-design.ts";

const references = path.join(PATHS.diagramDesign, "references");
const reference = (name: string) => fs.readFileSync(path.join(references, name), "utf8");

test("parseDiagramTypeFile reads the H1 title and the Best for line", () => {
	const parsed = parseDiagramTypeFile(
		"# Flowchart\n\n**Best for:** decision logic, onboarding routing.\n\n## Layout\n",
		"flowchart",
	);
	assert.deepEqual(parsed, {
		id: "flowchart",
		title: "Flowchart",
		bestFor: "decision logic, onboarding routing.",
	});
});

test("parseDiagramTypeFile takes the first of multiple Best for lines", () => {
	const parsed = parseDiagramTypeFile("# Alpha\n\n**Best for:** first.\n\n**Best for:** second.\n", "alpha");
	assert.equal(parsed?.bestFor, "first.");
});

test("parseDiagramTypeFile falls back to the first sentence after the H1", () => {
	const parsed = parseDiagramTypeFile("# Alpha\n\nA short overview. More detail follows.\n", "alpha");
	assert.deepEqual(parsed, { id: "alpha", title: "Alpha", bestFor: "A short overview." });
});

test("parseDiagramTypeFile falls back the title to the id and rejects empty text", () => {
	assert.equal(parseDiagramTypeFile("", "uml-class"), null);
	assert.equal(parseDiagramTypeFile("  \n\t", "uml-class"), null);
	assert.deepEqual(parseDiagramTypeFile("Body only.\n", "uml-class"), {
		id: "uml-class",
		title: "Uml class",
		bestFor: "Body only.",
	});
	assert.equal(parseDiagramTypeFile("# Only a title\n", "alpha")?.bestFor, "Only a title");
});

test("every vendored type file parses into a complete, non-empty entry", () => {
	const files = fs.readdirSync(references).filter(name => /^type-[a-z0-9-]+\.md$/.test(name));
	assert.equal(files.length, 52);
	for (const name of files) {
		const id = name.slice("type-".length, -".md".length);
		const parsed = parseDiagramTypeFile(reference(name), id);
		assert.ok(parsed, name);
		assert.equal(parsed.id, id);
		assert.ok(parsed.title.length > 0, `empty title: ${name}`);
		assert.ok(parsed.bestFor.length > 0, `empty bestFor: ${name}`);
	}
});

test("DIAGRAM_TYPES has 52 unique, sorted, bare ids", () => {
	assert.equal(DIAGRAM_TYPES.length, 52);
	const ids = DIAGRAM_TYPES.map(type => type.id);
	assert.equal(new Set(ids).size, 52);
	assert.deepEqual(ids, [...ids].sort());
	for (const id of ids) {
		assert.ok(!id.includes("type-"), id);
		assert.ok(!id.includes(".md"), id);
	}
});

test("diagramGuide composes the base guides and the type file in order", () => {
	const styleGuide = reference("style-guide.md");
	const guide = diagramGuide("flowchart");
	assert.ok(guide, "flowchart guide");
	assert.ok(guide.startsWith(styleGuide));
	assert.ok(guide.includes(reference("primitives-core.md")));
	assert.ok(guide.includes(reference("layout-budget.md")));
	assert.ok(guide.includes(reference("type-flowchart.md")));
	// Review 01-T67: Data/API is authoritative — flowchart is one of the four
	// ids that append semantic-patterns.md (the spec's older test bullet was a
	// copy error); sequence is a non-semantic control.
	assert.ok(guide.includes(reference("semantic-patterns.md")));
	assert.ok(!diagramGuide("sequence")?.includes(reference("semantic-patterns.md")));
	assert.ok(guide.indexOf(styleGuide) < guide.indexOf(reference("type-flowchart.md")));
});

test("diagramGuide adds semantic patterns only for the four selected ids", () => {
	const semantics = reference("semantic-patterns.md");
	for (const id of ["flowchart", "process", "data-flow", "architecture"]) {
		assert.ok(diagramGuide(id)?.includes(semantics), `${id} must include semantic patterns`);
	}
	for (const id of ["sequence", "state", "er", "tree"]) {
		assert.ok(!diagramGuide(id)?.includes(semantics), `${id} must not include semantic patterns`);
	}
});

test("diagramGuide rejects unknown and traversal ids", () => {
	for (const id of ["", "nope", "../style-guide", "flowchart/../../style-guide", "TYPE-er", "er.md"]) {
		assert.equal(diagramGuide(id), null, id);
	}
});

test("every guide is capped and starts with the style guide", () => {
	const styleGuide = reference("style-guide.md");
	for (const { id } of DIAGRAM_TYPES) {
		const guide = diagramGuide(id);
		assert.ok(guide, id);
		assert.ok(guide.length <= 60_015, `${id} guide too long: ${guide.length}`);
		assert.ok(guide.startsWith(styleGuide), id);
	}
	// Review 01-T67: the over-budget process guide trims the type chunk so the
	// trailing semantic-patterns chunk survives, then appends the marker.
	assert.ok(diagramGuide("process")?.endsWith("[diagram guide truncated at 60,000 characters]"));
});
