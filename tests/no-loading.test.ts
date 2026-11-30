/**
 * T167 / owner rule: no loading state anywhere in this lane.
 *
 * The allow-list below is EXPLICIT, not a category shorthand. Every remaining
 * user-facing loading surface in components/ is named with its owning lane:
 * AI turn/stream indicators (chat, artifacts, side-thread, reasoning,
 * braille-spinner), the graph/scene/PDF/study/study-space readers (lane BY),
 * plugin surfaces (plugin lane), the search palette, today's widgets, and the
 * sidebar/model-picker/dictation/session-overlay chrome. components/workspace.tsx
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
	// Graph / scene / PDF / study / study-space readers (lane BY)
	"graph-view.tsx", "md-blocks.tsx", "refresh-graph-button.tsx",
	"study/cards-panel.tsx", "study/material-reader.tsx", "study/notes-view.tsx",
	"study/pdf-reader.tsx", "study/scope-page.tsx", "study/slide-viewer.tsx",
	"study/subject-page.tsx", "study/subjects-overview.tsx",
	"study-space/files-panel.tsx", "study-space/tiles/chat-tile.tsx",
	"study-space/tiles/note-tile.tsx", "study-space/tiles/slides-tile.tsx",
	// Plugin surfaces (plugin lane)
	"plugin-model-picker.tsx", "plugin-view.tsx",
	"settings/plugin-settings-page.tsx", "settings/plugins-section.tsx",
	// Settings feature lanes inside the dialog shell
	"settings/keys-section.tsx", "settings/model-menu.tsx", "settings/token-section.tsx",
	"settings/update-settings.tsx",
	// Sidebar / picker / dictation / session chrome
	"model-picker.tsx", "sidebar.tsx", "dictation.tsx", "session-overlay.tsx",
	// Today widgets (their own lane)
	"today/today-screen.tsx",
	// Search palette
	"search-palette.tsx", "extraction-coverage.tsx",
]);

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
		assert.match(print, /cachedNotebook\(PRINT_CACHE_KEY\)/);
		assert.match(print, /window\.location\?\.search/);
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
			if (!/\.tsx?$/.test(file) || !pattern.test(readFileSync(file, "utf8"))) continue;
			const relative = file.replace(/\\/g, "/").replace(/^.*\/components\//, "");
			if (!ALLOWED_LOADING_SOURCES.has(relative)) found.push(relative);
		}
		assert.deepEqual(found.sort(), [], `unlisted loading surfaces: ${found.join(", ")}`);
	});
});
