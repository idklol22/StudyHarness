/**
 * T167 / owner rule: no loading state anywhere in this lane.
 *
 * Allow-list (other lanes own these surfaces and are intentionally not
 * rewritten here): AI turn indicators and streamed thinking in chat/artifacts,
 * the graph/PDF/study and study-space readers, the search palette, today's
 * widgets, and components/workspace.tsx (explicitly out of scope). This lane
 * owns the shell, the rail, the shared UI primitives, route transitions, the
 * settings dialog and app/globals.css; none of those may show a spinner,
 * skeleton, "Loading…" text or an app/…/loading.tsx route fallback.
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

const laneSources = [
	"app/globals.css",
	"app/layout.tsx",
	"components/app-rail.tsx",
	"components/menu-shell.tsx",
	"components/host-dialog.tsx",
	"components/settings/settings-dialog.tsx",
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

	it("keeps visited routes mounted and paused, never unmount-and-refetch", () => {
		const route = source("components/ui/route-transition.tsx");
		assert.match(route, /cache\.current\.set\(pathname, children\)/);
		assert.match(route, /router\.prefetch\(href\)/);
		const css = source("app/globals.css");
		assert.match(css, /\.lh-route-paused[\s\S]*animation-play-state:\s*paused/);
	});
});
