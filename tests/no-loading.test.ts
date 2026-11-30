/**
 * T167 / owner rule: no loading state anywhere in this lane.
 *
 * The allow-list below is EXPLICIT, not a category shorthand. Every remaining
 * user-facing loading surface in components/ is named with its owning lane:
 * AI turn/stream indicators (chat, artifacts, side-thread, reasoning,
 * braille-spinner) and plugin/sidebar/picker chrome. T176 swept every
 * reading surface — graph/scene/PDF/study/study-space/today/search-palette —
 * so those folders are now asserted clean below. components/workspace.tsx
 * is the spec's single named exception. Settings-dialog sub-sections not
 * listed here (keys, plugins, token usage, plugin settings, update, model
 * menus) belong to those feature lanes and are enumerated in the commit body.
 *
 * This lane owns the shell, the rail, the shared UI primitives, route
 * transitions, the settings/setup dialog frames, the print frame and
 * app/globals.css; none of those may show a spinner, skeleton, "Loading…"
 * text or an app/…/loading.tsx route fallback.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const source = (relative: string) => readFileSync(new URL(relative, root), "utf8");

function walk(dir: string, output: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) walk(path, output);
		else output.push(path);
	}
	return output;
}

/** Surfaces this review fixes or keeps on the first frame. */
const laneSources = [
	"app/globals.css",
	"app/layout.tsx",
	"app/study-notes/print/page.tsx",
	"components/app-rail.tsx",
	"components/menu-shell.tsx",
	"components/host-dialog.tsx",
	"components/settings/settings-dialog.tsx",
	"components/settings/agent-section.tsx",
	"components/setup-dialog.tsx",
	"components/ui/route-transition.tsx",
	"components/ui/toast.tsx",
	"components/ui/button.tsx",
	"components/ui/button-group.tsx",
	"components/ui/collapsible.tsx",
	"components/ui/input.tsx",
	"components/ui/textarea.tsx",
	"components/ui/tooltip.tsx",
	"components/ui/hint.tsx",
	"components/ui/separator.tsx",
	"components/ui/status-badge.tsx",
];

/** Explicit, narrowed allow-list: path → owning lane (documented in commit). */
const ALLOWED_LOADING_SOURCES = new Set([
	// AI turn / streamed thinking (chat & artifacts lane)
	"ai-elements/reasoning.tsx", "artifacts/dispatch-card.tsx", "artifacts/figure-card.tsx",
	"artifacts/image-card.tsx", "artifacts/live-tool-card.tsx", "artifacts/visual-card.tsx",
	"braille-spinner.tsx", "chat.tsx", "side-thread.tsx", "panel/side-panel.tsx",
	// T176: graph / scene / PDF / study / study-space / today / search-palette
	// are swept (asserted clean below), not allow-listed any more.
	// Plugin surfaces (plugin lane)
	"plugin-model-picker.tsx", "plugin-view.tsx",
	"settings/plugin-settings-page.tsx", "settings/plugins-section.tsx",
	// Settings feature lanes inside the dialog shell
	"settings/keys-section.tsx", "settings/model-menu.tsx", "settings/token-section.tsx",
	"settings/update-settings.tsx",
	// Sidebar / picker / dictation / session chrome
	"model-picker.tsx", "sidebar.tsx", "dictation.tsx", "session-overlay.tsx",
]);

/**
 * T176 sweep: every reading surface in these folders paints from a snapshot,
 * cached content or an honest empty state. No spinner, skeleton or wait text.
 * Genuine AI streaming (inline text arriving) is the only remaining motion,
 * and it lives in the allow-listed chat/artifacts surfaces above.
 */
const SWEPT_PATHS = [
	"components/graph-view.tsx",
	"components/refresh-graph-button.tsx",
	"components/md-blocks.tsx",
	"components/search-palette.tsx",
	"components/extraction-coverage.tsx",
	"components/study/",
	"components/study-space/",
	"components/today/",
	"components/theme-scene/",
	"components/theme-scenes/",
];
/**
 * 01-T176 review: pulse/bounce motion and the wait labels the sweep missed
 * (extracting…, Uploading…, Retrying…, Saving…) are loading states too.
 * Targeted labels only — a blanket "any ellipsis" rule would wrongly flag
 * legitimate dialog actions like note-tile's "Save note…".
 */
const SWEPT_LOADING = /\bLoading(?:\s+(?:chat|subjects|files|notes|cards|settings|keys|plugins|models|fonts|figure|image)|\.\.\.|…)|animate-(?:spin|pulse|bounce)|\bSkeleton\b|BrailleSpinner|search-palette-loading|note-loading|\b(?:extracting|uploading|retrying|saving)\s*(?:…|\.\.\.)|ctx-coverage-running|coverage-ring-running/i;
/** Comments that SAY "no Loading…" are not a loading surface. */
function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("no loading states in the BZ lane", () => {
	it("removes every app/**/loading.tsx route fallback", () => {
		const files = walk(fileURLToPath(new URL("app", root))).filter((file) => file.endsWith("loading.tsx"));
		assert.deepEqual(files, [], `route loading files remain: ${files.join(", ")}`);
	});

	it("has no skeleton primitive in the shared UI", () => {
		assert.equal(existsSync(new URL("components/ui/skeleton.tsx", root)), false);
		assert.doesNotMatch(source("app/globals.css"), /lh-skeleton|skeleton-pulse/);
	});

	it("has no spinner, skeleton or Loading text on lane-owned surfaces", () => {
		for (const relative of laneSources) {
			const text = source(relative);
			if (!relative.endsWith(".css")) {
				assert.doesNotMatch(text, /Loading(?:\s+(?:settings|plugins|keys|models|fonts|files|chat|figure|image)|\.\.\.|…)/i, `${relative} shows loading text`);
			}
			assert.doesNotMatch(text, /\bSkeleton\b|animate-spin|BrailleSpinner|data-testid="skeleton"/, `${relative} shows a placeholder`);
		}
	});

	it("T176 swept every reading surface: no wait state in graph/scene/PDF/study/study-space/today/search-palette", () => {
		const found: string[] = [];
		for (const file of walk(fileURLToPath(new URL("components", root)))) {
			if (!/\.tsx?$/.test(file)) continue;
			const relative = file.replace(/\\/g, "/").replace(/^.*\/components\//, "");
			const swept = SWEPT_PATHS.some((prefix) => {
				const local = prefix.slice("components/".length);
				return prefix.endsWith("/") ? relative.startsWith(local) : relative === local;
			});
			if (swept && SWEPT_LOADING.test(stripComments(readFileSync(file, "utf8")))) found.push(relative);
		}
		assert.deepEqual(found.sort(), [], `reading states remain: ${found.join(", ")}`);
	});

	it("01-T176 review: the four missed wait surfaces are swept, not allow-listed", () => {
		// Extraction coverage: last real numbers + real fill, no pulse or
		// "extracting…"; the Extract button is merely inert while running.
		const coverage = stripComments(source("components/extraction-coverage.tsx"));
		assert.doesNotMatch(coverage, /animate-(?:pulse|bounce)|extracting…|ctx-coverage-running|coverage-ring-running/i);
		assert.match(coverage, /aria-busy=\{busy\}/);
		assert.match(coverage, /<CoverageRingGlyph fill=\{fill\} \/>/);
		// Files table: a stable button label and a last-known digest state.
		const files = stripComments(source("components/study/files-table.tsx"));
		assert.match(files, /<UploadIcon className="size-3\.5" \/>Add files<\/button>/);
		assert.match(files, /aria-busy=\{busy\}/);
		assert.doesNotMatch(files, /Uploading…|Retrying…/i);
		// The sibling card view had the same pending-digest wait label.
		assert.doesNotMatch(stripComments(source("components/study/subject-files.tsx")), /Retrying…/i);
		// Note tile: a steady "Save note" label; outcome in the status/error row.
		const note = stripComments(source("components/study-space/tiles/note-tile.tsx"));
		assert.match(note, /aria-busy=\{dialog\.saving\}/);
		assert.match(note, />\s*Save note\s*<\/button>/);
		assert.doesNotMatch(note, /dialog\.saving \? "Saving…"/i);
		// The shared editor's autosave status row carries no wait text either.
		assert.doesNotMatch(stripComments(source("components/study-space/tiles/note-editor.tsx")), /status === "saving" && <span>Saving…<\/span>/i);
		// "Save note…" (the dialog-opening action) is legitimate and stays.
		assert.match(note, />Save note…<\/button>/);
	});

	it("the settings dialog paints a cached record on its first frame", () => {
		const text = source("components/settings/settings-dialog.tsx");
		assert.match(text, /localStorage\?\.getItem\(SETTINGS_CACHE_KEY\)/);
		assert.match(text, /useState<UserSettings \| null>\(cachedSettings\)/);
	});

	it("the settings prompt group and setup dialog paint device snapshots, not placeholders", () => {
		const prompts = source("components/settings/agent-section.tsx");
		assert.match(prompts, /PROMPTS_CACHE_KEY/);
		assert.match(prompts, /useState<PromptView>\(cachedPrompts\)/);
		assert.doesNotMatch(prompts, /Loading prompt segments/);
		const setup = source("components/setup-dialog.tsx");
		assert.match(setup, /SETUP_CATALOG_CACHE_KEY/);
		assert.match(setup, /setupStage\(catalog\?\.providers \?\? deviceCatalog\?\.providers \?\? \[\]\)/);
		assert.doesNotMatch(setup, /setup-stage-loading|Loading models/);
	});

	it("the print frame never suspends to an empty fallback", () => {
		const print = source("app/study-notes/print/page.tsx");
		assert.doesNotMatch(print, /<Suspense|fallback=\{null\}|useSearchParams/);
		assert.match(print, /useSnapshot<Notebook>/);
		assert.match(print, /useQueryString\(\)/);
	});

	it("keeps visited routes mounted and paused, never unmount-and-refetch", () => {
		const route = source("components/ui/route-transition.tsx");
		assert.match(route, /router\.prefetch\(href\)/);
		// Cache writes happen after commit (layout effect), never during render.
		assert.match(route, /useLayoutEffect\(\(\) => \{\s*setCache\(/);
		assert.doesNotMatch(route, /cache\.current\.set\(pathname, children\)/);
		const css = source("app/globals.css");
		assert.match(css, /\.lh-route-paused[\s\S]*animation-play-state:\s*paused/);
	});

	it("the remaining loading surfaces are exactly the explicit allow-list", () => {
		const pattern = /["'`][^"'`]*Loading(?:\s+[\w-]+)*(?:…|\.\.\.)[^"'`]*["'`]|animate-spin|\bSkeleton\b|BrailleSpinner/;
		const found: string[] = [];
		for (const file of walk(fileURLToPath(new URL("components", root)))) {
			if (!/\.tsx?$/.test(file) || !pattern.test(stripComments(readFileSync(file, "utf8")))) continue;
			const relative = file.replace(/\\/g, "/").replace(/^.*\/components\//, "");
			if (!ALLOWED_LOADING_SOURCES.has(relative)) found.push(relative);
		}
		assert.deepEqual(found.sort(), [], `unlisted loading surfaces: ${found.join(", ")}`);
	});
});
