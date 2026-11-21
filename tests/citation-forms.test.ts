/** Every common way a tutor names a subject file becomes a clickable citation chip. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { citationToken, findCitations, linkCitations, parseCitationToken, type CitationMaterial } from "../components/panel/citations.ts";

const mats: CitationMaterial[] = [
	{ id: "p10", fileName: "P10-10.pdf", pageCount: 40 },
	{ id: "notes", fileName: "notes.md", pageCount: 0 },
	{ id: "file", fileName: "file.pdf", pageCount: 10 },
	{ id: "lecture", fileName: "Lecture 3 - Graphs.pdf", pageCount: 30, title: "Graph Theory" },
	{ id: "bold", fileName: "14 (1).pdf", pageCount: 40 },
];

const vectors = [
	{ input: "P10-10.PDF", id: "p10", page: 1, label: "P10-10.PDF" },
	{ input: "(P10-10.pdf, p. 10)", id: "p10", page: 10, label: "(P10-10.pdf, p. 10)" },
	{ input: "p10-10.pdf page 3", id: "p10", page: 3, label: "p10-10.pdf page 3" },
	{ input: "file.pdf p.3-4", id: "file", page: 3, label: "file.pdf p.3-4" },
	{ input: "[notes.md]", id: "notes", page: 1, label: "[notes.md]" },
	{ input: "(lecture 3 - graphs, p. 7)", id: "lecture", page: 7, label: "(lecture 3 - graphs, p. 7)" },
	{ input: "Lecture 3 - Graphs.pdf, p. 12", id: "lecture", page: 12, label: "Lecture 3 - Graphs.pdf, p. 12" },
	{ input: "(Graph Theory, pp. 12–14)", id: "lecture", page: 12, label: "(Graph Theory, pp. 12–14)" },
];

describe("citation forms", () => {
	for (const v of vectors) {
		it(`matches ${v.input}`, () => {
			const hits = findCitations(v.input, mats);
			assert.equal(hits.length, 1, `expected one match in ${v.input}, got ${JSON.stringify(hits)}`);
			const h = hits[0]!;
			assert.equal(h.materialId, v.id);
			assert.equal(h.page ?? 1, v.page, "page (file-only forms default to 1)");
			assert.equal(v.input.slice(h.start, h.end), v.label, "start/end slice");
			assert.equal(h.text, v.label, "label is the exact source text");
		});
	}

	it("omits page only for file-only citations", () => {
		assert.equal(findCitations("P10-10.PDF", mats)[0]?.page, undefined);
		assert.equal(findCitations("[notes.md]", mats)[0]?.page, undefined);
		assert.equal(findCitations("(P10-10.pdf, p. 10)", mats)[0]?.page, 10);
	});

	it("accepts the other page markers", () => {
		for (const form of ["file.pdf p 4", "file.pdf pp. 4", "file.pdf pp 4", "file.pdf pages 4", "file.pdf pages 4-5"]) {
			assert.equal(findCitations(form, mats)[0]?.page, 4, form);
		}
	});

	it("keeps trailing sentence punctuation out of the chip", () => {
		const [hit] = findCitations("See P10-10.PDF.", mats);
		assert.equal(hit?.text, "P10-10.PDF");
	});

	it("leaves unknown, out-of-range, fenced, linked and markdown-link text plain", () => {
		assert.deepEqual(findCitations("(unknown.pdf, p. 2)", mats), []);
		assert.deepEqual(findCitations("file.pdf p. 99", mats), []);
		assert.deepEqual(findCitations("```\nP10-10.pdf page 3\n```", mats), []);
		assert.deepEqual(findCitations(citationToken("p10", 3, "(P10-10.pdf, p. 3)"), mats), []);
		assert.deepEqual(findCitations("[notes.md](https://example.com)", mats), []);
		assert.equal(findCitations("[notes.md]", mats).length, 1, "bare brackets still match");
	});

	it("consumes markdown emphasis wrappers without leaking markers into the label", () => {
		const bold = findCitations("**14 (1).pdf**", mats);
		assert.equal(bold.length, 1, JSON.stringify(bold));
		assert.equal(bold[0]!.text, "14 (1).pdf");
		assert.equal(bold[0]!.page, undefined);

		const italic = findCitations("*14 (1).pdf*", mats);
		assert.equal(italic.length, 1, JSON.stringify(italic));
		assert.equal(italic[0]!.text, "14 (1).pdf");

		const underscore = findCitations("__14 (1).pdf__", mats);
		assert.equal(underscore.length, 1, JSON.stringify(underscore));
		assert.equal(underscore[0]!.text, "14 (1).pdf");

		const bracketed = findCitations("**[14 (1).pdf]**", mats);
		assert.equal(bracketed.length, 1, JSON.stringify(bracketed));
		assert.equal(bracketed[0]!.text, "[14 (1).pdf]");

		const ranged = findCitations("**file.pdf p.3-4**", mats);
		assert.equal(ranged.length, 1, JSON.stringify(ranged));
		assert.equal(ranged[0]!.page, 3);
		assert.equal(ranged[0]!.text, "file.pdf p.3-4");
	});

	it("keeps bracket wrappers in the label and trailing prose punctuation out of the chip", () => {
		assert.equal(findCitations("[**notes.md**]", mats)[0]?.text, "[notes.md]");
		assert.equal(findCitations("[[notes.md]]", mats)[0]?.text, "[notes.md]");
		assert.equal(findCitations("**[14 (1).pdf]**", mats)[0]?.text, "[14 (1).pdf]");
	});

	it("drops emphasis markers in linkCitations and keeps the token label clean", () => {
		const linked = linkCitations("Read **14 (1).pdf** now", mats);
		assert.ok(!linked.includes("*"), `stray emphasis marker in: ${linked}`);
		assert.ok(linked.includes("`lh-cite|bold|1|14 (1).pdf`"), linked);
		assert.ok(linkCitations("**file.pdf**'s", mats).includes("`lh-cite|file|1|file.pdf`'s"));
		assert.ok(linkCitations("**file.pdf**)", mats).includes("`lh-cite|file|1|file.pdf`)"));
	});

	it("still matches emphasis glued to a word or to another citation", () => {
		assert.equal(findCitations("See**file.pdf** now", mats).length, 1);
		assert.equal(findCitations("**file.pdf**and more", mats).length, 1);
		assert.equal(findCitations("**file.pdf****notes.md**", mats).length, 2);
		assert.equal(findCitations("**file.pdf**notes.md", mats).length, 2);
	});

	it("does not treat an underscore inside a word as a wrapper", () => {
		assert.deepEqual(findCitations("A_file.pdf", mats), []);
	});
});

describe("citation token round-trip", () => {
	it("parses back every linked form and preserves all other text exactly", () => {
		const src = "Intro P10-10.PDF then (P10-10.pdf, p. 10) and p10-10.pdf page 3, plus [notes.md].";
		const out = linkCitations(src, mats);
		const restored = out.replace(/`lh-cite\|([^|]+)\|(\d+)\|([^`]*)`/g, (_m, _id, _page, label: string) => label);
		assert.equal(restored, src);
		const tokens = [...out.matchAll(/`lh-cite\|([^|]+)\|(\d+)\|([^`]*)`/g)];
		assert.equal(tokens.length, 4);
		const code = (n: number) => tokens[n]![0].slice(1, -1); // renderer passes bare inline-code content
		assert.deepEqual(parseCitationToken(code(0)), { materialId: "p10", page: 1, label: "P10-10.PDF" });
		assert.deepEqual(parseCitationToken(code(1)), { materialId: "p10", page: 10, label: "(P10-10.pdf, p. 10)" });
		assert.equal(parseCitationToken(code(2))?.page, 3);
		assert.deepEqual(parseCitationToken(code(3)), { materialId: "notes", page: 1, label: "[notes.md]" });
	});

	it("leaves fenced code untouched and never re-links an existing token", () => {
		const src = "a [notes.md] b\n```\n[notes.md]\n```";
		const once = linkCitations(src, mats);
		assert.ok(once.includes("`lh-cite|notes|1|[notes.md]`"));
		assert.ok(once.includes("```\n[notes.md]\n```"));
		assert.equal(linkCitations(once, mats), once);
	});
});
