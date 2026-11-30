/** QC-r1: remaining route/UI hardening regressions. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("QC-r1 hardening", () => {
	it("serves unextracted page text on demand instead of an empty string", () => {
		const route = source("../app/api/study/pages/[materialId]/[page]/route.ts");
		assert.match(route, /study\.lookupPages\(material\.sha256, \{ pages: \[n\] \}\)/);
		assert.doesNotMatch(route, /study\.readMemory\(material\.sha256\)\.pages\[n\] \?\? ""/);
	});

	it("sends sandbox/no-sniff headers for managed material bytes and hides raw errors", () => {
		const route = source("../app/api/study/materials/[materialId]/file/route.ts");
		assert.match(route, /"Content-Security-Policy": "sandbox"/);
		assert.match(route, /"X-Content-Type-Options": "nosniff"/);
		assert.doesNotMatch(route, /: error\.message :/);
	});

	it("refuses a card topic outside the subject", () => {
		const cards = source("../src/server/study-cards.ts");
		assert.match(cards, /if \(!target\) throw new Error\("That topic no longer exists in this subject\."\)/);
	});

	it("does not misclassify a text note containing the PDF header", () => {
		const svc = source("../src/server/study.ts");
		assert.match(svc, /if \(isTextName\(input\.fileName\) \|\| !bytes\.subarray\(0, 1024\)\.includes\(PDF_MAGIC\)\) return addText\(bytes, input\);/);
	});

	it("confirms an irreversible file removal", () => {
		const files = source("../components/study/files-table.tsx");
		assert.match(files, /action === "remove-material"/);
		assert.match(files, /confirm\(`Remove/);
	});

	it("applies the URL hash after hydration, not in the first render", () => {
		for (const file of ["../components/study/subject-page.tsx", "../components/study/scope-page.tsx"]) {
			const text = source(file);
			assert.match(text, /const INITIAL_HASH = typeof window === "undefined" \? "" : window\.location\.hash/);
			assert.doesNotMatch(text, /useState\(\(\) => tabFromHash\(typeof window/);
		}
	});

	it("serializes per-scope context refreshes", () => {
		const ctx = source("../src/server/study-context.ts");
		assert.match(ctx, /const queues = new Map<string, Promise<unknown>>\(\)/);
		assert.match(ctx, /await exclusive\(key, async \(\) =>/);
	});

	it("seeds the 2D map from the device snapshot and caches new data", () => {
		const map = source("../components/study/subject-map.tsx");
		assert.match(map, /readLocalSnapshot<StudyMap>\(STUDY_MAP_SNAPSHOT_KEY\)/);
		assert.match(map, /writeLocalSnapshot\(STUDY_MAP_SNAPSHOT_KEY, full\)/);
	});

	it("closes the idea overlay on Escape from anywhere", () => {
		const overlay = source("../components/study/subject-idea-overlay.tsx");
		assert.match(overlay, /window\.addEventListener\("keydown", onKey\)/);
	});

	it("clears an interrupted image drag", () => {
		const viewer = source("../components/study/image-viewer.tsx");
		assert.match(viewer, /onPointerCancel=\{\(\) => \{ drag\.current = null; \}\}/);
		assert.match(viewer, /onLostPointerCapture=\{\(\) => \{ drag\.current = null; \}\}/);
	});

	it("bounds JSON bodies by the streamed bytes, not the declared length", () => {
		for (const file of ["../app/api/study/notes/route.ts", "../app/api/study/cards/route.ts"]) {
			assert.match(source(file), /readBoundedJson\(request,/);
		}
	});

	it("seeds topic context after a bulk accept", () => {
		const route = source("../app/api/study/library/route.ts");
		assert.match(route, /const \{ topics, accepted \} = study\.acceptAllSuggestions\(/);
		assert.match(route, /if \(accepted\.length\) seedAcceptedTopics\(accepted/);
	});
});
