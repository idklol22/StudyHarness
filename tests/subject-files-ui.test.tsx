/**
 * T86 — a real static render of the Files tab. Two library materials carry the same SHA-256:
 * one has the legacy stored title "13 (1" and the other has no meta. The tab must show ONE card
 * with the closing bracket intact, not two cards (one truncated, one raw). A third, separate file
 * has no extension, so its card must keep the hyphen in "no-ext".
 *
 * tsx uses the classic JSX transform, so `React` must be a resolvable global. No CSS stub, router
 * or browser is needed: SubjectFiles renders with useEffect/useState/useMemo support from React
 * itself, and its import chain has no CSS modules.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubjectFiles } from "../components/study/subject-files.tsx";
import { emptyLibrary, type Library, type Material } from "../src/core/study/model.ts";

const sha = "e".repeat(64);

const legacy: Material = {
	id: "x",
	sha256: sha,
	fileName: "13 (1).pdf",
	pageCount: 10,
	bytes: 1000,
	scope: { subjectId: "s1" },
	addedAt: "2026-01-01T00:00:00Z",
	meta: { title: "13 (1" },
};

const raw: Material = {
	...legacy,
	id: "y",
	meta: undefined,
};

// A separate hash so it gets its own card: its name has no extension and must keep its hyphen.
const noExt: Material = {
	...legacy,
	id: "z",
	sha256: "f".repeat(64),
	fileName: "no-ext",
	meta: undefined,
};

const library: Library = { ...emptyLibrary(), materials: [legacy, raw, noExt] };

function render(files: readonly Material[] = [legacy, raw]) {
	const html = renderToStaticMarkup(
		<SubjectFiles library={library} subjectId="s1" files={files} progress={[]} />,
	);
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	return { html, doc };
}

describe("SubjectFiles — shared-hash cards", () => {
	it("renders exactly one card per hash with the closing bracket intact", () => {
		const { doc } = render();
		const cards = [...doc.querySelectorAll('[data-testid="file-card"]')];
		assert.equal(cards.length, 1, "the two materials share one hash, so there is one card");

		const card = cards[0]!;
		const name = card.querySelector("span")!; // first span is the 15px semibold file name
		assert.equal(name.textContent, "13 (1)", "the name keeps its closing bracket, not the truncated prefix");
		assert.match(name.className, /text-\[15px\]/);
		assert.match(name.className, /font-semibold/);
		assert.match(card.textContent ?? "", /13 \(1\)/, "the rendered text contains the closed form");
		assert.match(card.textContent ?? "", /Not opened/, "the status badge is still on the card");
		assert.equal(card.getAttribute("data-material-id"), "x", "the winning copy supplies the id");
	});

	it("never repeats a data-material-id across cards", () => {
		const { doc } = render();
		const ids = [...doc.querySelectorAll("[data-material-id]")].map((el) => el.getAttribute("data-material-id"));
		assert.equal(ids.length, 1);
		assert.deepEqual(ids, ["x"]);
		assert.equal(new Set(ids).size, ids.length, "no duplicate id");
	});

	it("shows an extension-less file name with its hyphen intact", () => {
		const { doc } = render([noExt]);
		const cards = [...doc.querySelectorAll('[data-testid="file-card"]')];
		assert.equal(cards.length, 1);
		const card = cards[0]!;
		assert.equal(card.getAttribute("data-material-id"), "z");
		const name = card.querySelector("span")!; // first span is the 15px semibold file name
		assert.equal(name.textContent, "no-ext", "the card reads 'no-ext', never the truncated 'no ext'");
		assert.match(name.className, /text-\[15px\]/);
		assert.match(name.className, /font-semibold/);
	});
});
