/** T185 UI: batch upload sheet and Files tab role chips. linkedom + static markup only. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { BatchUploadSheet, acceptable, formFor } from "../components/study/batch-upload-sheet";
import { SubjectFiles } from "../components/study/subject-files";
import { addMaterial, createSubject, emptyLibrary, type Library } from "../src/core/study/model.ts";

const doc = (html: string) => parseHTML(`<html><body>${html}</body></html>`).document;
const file = (name: string) => new File(["x"], name);

describe("batch upload sheet", () => {
	it("lists every file with a shared form and no blocking spinner", () => {
		const d = doc(renderToStaticMarkup(<BatchUploadSheet subjectId="s1" files={[file("a.pdf"), file("b.pdf")]} onClose={() => {}} onLibrary={() => {}} />));
		assert.equal(d.querySelectorAll("[data-testid=batch-row]").length, 2);
		assert.ok(d.querySelector("[data-testid=batch-shared] select[aria-label=Role]"));
		assert.ok(d.querySelector("[data-testid=batch-folder]"));
		assert.equal(d.querySelector("[aria-busy=true]"), null);
		assert.match(d.querySelector("[data-testid=batch-start]")!.textContent!, /Add 2 files/);
	});
	it("sends the shared form with per-file overrides on top", () => {
		const f = formFor("s1", "b1", { role: "reference", sourceLabel: "Past year", year: "2024" }, { sourceLabel: "Mock", note: "hard" }, file("a.pdf"));
		assert.equal(f.get("role"), "reference");
		assert.equal(f.get("sourceLabel"), "Mock");
		assert.equal(f.get("year"), "2024");
		assert.equal(f.get("note"), "hard");
		assert.equal(f.get("batchId"), "b1");
	});
	it("keeps only supported files", () => assert.deepEqual(acceptable([file("a.pdf"), file("b.png"), file("c.md")]).map((x) => x.name), ["a.pdf", "c.md"]));
});

describe("files tab chips", () => {
	it("shows Core and Reference chips with the source", () => {
		let lib: Library = emptyLibrary();
		const s = createSubject(lib, "Algo"); lib = s.library;
		const a = addMaterial(lib, { sha256: "a".repeat(64), fileName: "a.pdf", pageCount: 3, bytes: 1, scope: { subjectId: s.subject.id } }); lib = a.library;
		const b = addMaterial(lib, { sha256: "b".repeat(64), fileName: "b.pdf", pageCount: 3, bytes: 1, scope: { subjectId: s.subject.id }, tags: { role: "reference", year: 2024 } }); lib = b.library;
		const d = doc(renderToStaticMarkup(<SubjectFiles library={lib} subjectId={s.subject.id} files={lib.materials} progress={[]} onSetTags={() => {}} />));
		assert.deepEqual([...d.querySelectorAll("[data-testid=role-chip]")].map((c) => c.textContent).sort(), ["Core", "Reference · Past year 2024"]);
		assert.equal(d.querySelectorAll("[data-testid=file-select]").length, 2);
	});
});

describe("bulk bar", () => {
	it("has no window.prompt", () => {
		const src = readFileSync("components/study/subject-files.tsx", "utf8") as string;
		assert.equal(src.includes("window.prompt"), false);
		assert.ok(src.includes("bulk-input"));
	});
});
