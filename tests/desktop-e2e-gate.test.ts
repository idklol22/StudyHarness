/** Regression gates for the packaged serverless e2e's own checks.
 *
 * 01-T175 review: the "no loading state" watcher must see the plain-text
 * `Loading subjects…` / `Loading settings…` nodes, the warm launch must be
 * instrumented, in-app navigation time must be measured from real link clicks,
 * favicon must be served (not exempted), the deep link must select a non-default
 * section, and a dead topics job must not satisfy the upload check.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const loading = require("../scripts/e2e-loading-state.cjs") as {
	loadingStateFindings: (entries: Array<{ label: string; marker?: string; text: string; visible: boolean; marked: boolean }>) => string[];
	watcherSource: () => string;
};
const upload = require("../scripts/e2e-upload-progress.cjs") as {
	topicsJobStarted: (
		activity: unknown,
		library: unknown,
		options: { fileName: string; materialId: string },
	) => { ok: boolean; live: boolean; digest: string };
};
const root = fileURLToPath(new URL("..", import.meta.url));
const script = fs.readFileSync(`${root}scripts/e2e-desktop-serverless.cjs`, "utf8");

const plain = (text: string, visible = true) => ({ label: `p: ${text}`, text, visible, marked: false });

describe("packaged e2e: loading-state detector", () => {
	it("fails on BOTH plain-text loading states, including unmarked <p>s", () => {
		const subjects = loading.loadingStateFindings([plain("Loading subjects…")]);
		const settings = loading.loadingStateFindings([plain("Loading settings…")]);
		assert.equal(subjects.length, 1, "unmarked 'Loading subjects…' is detected");
		assert.equal(settings.length, 1, "unmarked 'Loading settings…' is detected");
		assert.deepEqual(
			loading.loadingStateFindings([plain("Loading subjects…"), plain("Loading settings…")]).length,
			2,
		);
	});

	it("matches preparing/fetching, ignores hidden text and settled content", () => {
		assert.equal(loading.loadingStateFindings([plain("Preparing notes…")]).length, 1);
		assert.equal(loading.loadingStateFindings([plain("Fetching settings…")]).length, 1);
		assert.deepEqual(loading.loadingStateFindings([plain("Loading subjects…", false)]), []);
		assert.deepEqual(loading.loadingStateFindings([plain("Topics pending; retry")]), []);
		assert.deepEqual(loading.loadingStateFindings([plain("No subjects yet — add one with +.")]), []);
	});

	it("still sees spinner/skeleton markers attached to a status", () => {
		const findings = loading.loadingStateFindings([
			{ label: "braille-spinner", marker: "braille-spinner", text: "", visible: true, marked: true },
			{ label: "status: idle", marker: "role=status", text: "All done", visible: true, marked: true },
		]);
		assert.deepEqual(findings, ["braille-spinner"]);
	});

	it("installs a continuous document-start watcher", () => {
		const source = loading.watcherSource();
		assert.match(source, /MutationObserver/);
		assert.match(source, /setInterval\(check, 40\)/);
		assert.match(source, /window\.__lhLoadingCheck/);
		assert.match(source, /loading\|preparing\|fetching/);
		assert.ok(script.includes("evaluateOnNewDocument(source)"), "watcher runs before each navigation");
		assert.ok(script.includes("await instrument(page)"), "cold target is instrumented");
		assert.equal(script.split("await instrument(page)").length - 1, 2, "warm target is instrumented too");
		assert.ok(script.includes("loadWindow"), "a load-window screenshot is saved per navigation");
		assert.ok(script.includes("lh.snapshot.v1:"), "snapshot-first content is seeded before navigation");
		const sidebar = fs.readFileSync(`${root}components/sidebar.tsx`, "utf8");
		assert.ok(!sidebar.includes('text-muted-foreground">Loading…'), "the sessions list paints no loading line");
	});
});

describe("packaged e2e: topics job proof", () => {
	const id = "mat-1";
	const library = { library: { materials: [{ id, digest: { status: "pending" } }] } };
	const options = { fileName: "e2e-notes.pdf", materialId: id };

	it("rejects a bare pending digest with no live activity", () => {
		const result = upload.topicsJobStarted({ studyWork: [{ title: "Understanding e2e-notes.pdf", activity: "Starting…", log: ["New file in the subject: 1 page"] }] }, library, options);
		assert.equal(result.ok, false);
		assert.equal(result.live, false);
	});

	it("rejects a failed job that died before doing work", () => {
		const failed = { library: { materials: [{ id, digest: { status: "failed" } }] } };
		assert.equal(upload.topicsJobStarted({ studyWork: [] }, failed, options).ok, false);
	});

	it("accepts a keyless failure that reached the model stage, not one that died early", () => {
		const keyless = { library: { materials: [{ id, digest: { status: "failed", error: "no configured model for role \"extractor\" — set your model slots" } }] } };
		assert.equal(upload.topicsJobStarted({ studyWork: [] }, keyless, options).ok, true);
	});

	it("accepts a live activity step for the uploaded file, or a completed digest", () => {
		const live = upload.topicsJobStarted({
			studyWork: [{
				title: "Understanding e2e-notes.pdf",
				activity: "Extracting the text of pages 1–1 of 1…",
				log: ["New file in the subject: 1 page", "Extracting the text of pages 1–1 of 1…"],
			}],
		}, library, options);
		assert.equal(live.ok, true);
		assert.equal(live.live, true);
		const done = { library: { materials: [{ id, digest: { status: "done" } }] } };
		assert.equal(upload.topicsJobStarted({ studyWork: [] }, done, options).ok, true);
	});
});

describe("packaged e2e: no loading frames in prerendered surfaces", () => {
	it("the surfaces the watcher saw never render a loading line", () => {
		for (const file of [
			"components/study/subjects-overview.tsx",
			"components/study/subject-page.tsx",
			"components/study-space/files-panel.tsx",
			"components/settings/settings-dialog.tsx",
			"components/settings/keys-section.tsx",
			"components/settings/plugins-section.tsx",
			"components/sidebar.tsx",
		]) {
			const code = fs.readFileSync(`${root}${file}`, "utf8");
			if (!file.includes("settings-dialog")) {
				assert.doesNotMatch(code, /Loading (subjects|keys|plugins|files)…/, file);
			}
			assert.ok(!/<div[^>]*>Loading…<\/div>/.test(code), file);
		}
		const settings = fs.readFileSync(`${root}components/settings/settings-dialog.tsx`, "utf8");
		// Lane BZ removed the tagged settings loading frame entirely: settings paint from the cache.
		assert.ok(!settings.includes('data-testid="settings-loading"'), "no settings loading frame");
		assert.ok(settings.includes("cachedSettings"), "settings paint from the cache before the fetch lands");
	});
});

describe("packaged e2e: report/gate agreement", () => {
	it("serves favicon.ico instead of exempting its 404", () => {
		assert.ok(!script.includes("(/\/favicon\\.ico(\\?|$)/.test(url) && response.status() === 404)"), "no favicon response exemption");
		assert.ok(script.includes("/favicon\\.ico(\\?|$)/.test(entry.url)"), "assert the favicon was not exempted");
	});

	it("drives real in-app links and reports MPA navigation separately from page.goto loads", () => {
		assert.ok(script.includes("metrics.inAppNavigationsMs"), "in-app navigation timings");
		assert.ok(script.includes("metrics.fullDocumentLoadsMs"), "full document load timings");
		assert.ok(!script.includes("metrics.routeSwitchesMs"), "page.goto timings are no longer called route switches");
		for (const selector of ['a[aria-label="Subjects"]', "subject-row-", 'a[aria-label="Today"]']) {
			assert.ok(script.includes(selector), `real link click: ${selector}`);
		}
		assert.ok(script.includes("clickLink("), "link clicks are driven through the e2e");
	});

	it("01-T176 review: reports both subject-row timings and the unverified packaged checks", () => {
		assert.ok(script.includes("firstClickToVisibleMs"), "first click -> visible (focus guard included)");
		assert.ok(script.includes("secondClickToVisibleMs"), "second click -> visible (the <100ms soft nav)");
		assert.ok(script.includes("subject row: first click"), "the two figures are labelled in the checks list");
		assert.ok(script.includes("PENDING_VERIFICATION"), "a pending list exists");
		assert.ok(script.includes('status: "pending"'), "the packaged soft-nav e2e is marked pending");
		assert.ok(script.includes('status: "owner-confirmed"'), "the Today re-measure is marked owner-confirmed");
		assert.ok(script.includes("pending: PENDING_VERIFICATION"), "the report exposes the pending items");
		// The guard must not silently vanish: firstClick must include its wait.
		assert.ok(script.includes("await sleep(450)"), "the 350ms focus guard is still exercised");
	});

	it("deep-links to Appearance and proves the section was selected", () => {
		assert.ok(script.includes("learnharness://settings/appearance"), "non-default section");
		assert.ok(script.includes('[data-testid="section-appearance"]'), "appearance section is visible");
		assert.ok(script.includes('assert.equal(current, "true"'), "the Appearance nav is asserted current");
	});
});
