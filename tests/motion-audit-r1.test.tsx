/**
 * 01-AQB-r1 regressions — navigation, search and chrome.
 * The query-truncation check is a real behaviour test; the lifecycle rules
 * that need a live router/shell are pinned at their source of truth.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";

const src = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

it("query truncation never splits a surrogate pair (encodeURIComponent stays safe)", async () => {
	const { paletteRequestQuery } = await import("../components/search-palette.tsx");
	const query = "a".repeat(199) + "\ud83d\ude00" + "trailing text";
	const capped = paletteRequestQuery(query, 200);
	assert.equal(capped.length, 199, "the high surrogate is dropped, not left dangling");
	assert.doesNotThrow(() => encodeURIComponent(capped));
	assert.equal(paletteRequestQuery("short", 200), "short");
});

it("the palette invalidates its cursor when the row set changes", () => {
	const palette = src("../components/search-palette.tsx");
	assert.match(palette, /const id = \+\+requestRef\.current;[\s\S]{0,320}setSelected\(0\);/);
});

it("IME-confirming Enter does not activate a palette row or a session row", () => {
	const palette = src("../components/search-palette.tsx");
	const sidebar = src("../components/sidebar.tsx");
	assert.match(palette, /event\.nativeEvent\?\.isComposing \|\| event\.nativeEvent\?\.keyCode === 229/);
	assert.match(sidebar, /if \(e\.nativeEvent\?\.isComposing\) return;/);
});

it("the narrow-window toggle uses the effective (rendered) drawer state", () => {
	const sidebar = src("../components/sidebar.tsx");
	assert.match(sidebar, /if \(narrow\) \{\s*localStorage\.setItem\(STORAGE_KEY, "1"\)/);
	assert.doesNotMatch(sidebar, /if \(narrow && !open\) \{/);
});

it("a malformed /api/chats payload cannot replace the last good snapshot", () => {
	const sidebar = src("../components/sidebar.tsx");
	assert.match(sidebar, /if \(!res\.ok\) return;/);
	assert.match(sidebar, /if \(!Array\.isArray\(d\.chats\)\) return;/);
	assert.match(sidebar, /chats\.filter\(\(c\): c is ChatListItem/);
});

it("a pending route transition always has a release path", () => {
	const route = src("../components/ui/route-transition.tsx");
	assert.match(route, /const clearPending = useCallback\(\(\): void =>/, "one cancel path for all outcomes");
	assert.match(route, /if \(href === pathname\) \{[\s\S]{0,320}clearPending\(\)/);
	assert.match(route, /if \(pendingRef\.current !== null\) clearPending\(\)/, "a click on the current door releases a cancelled transition");
	assert.match(route, /useEffect\(\(\) => \{ clearPending\(\); \}, \[pathname, clearPending\]\)/);
});

it("toast timer handles are pruned after they fire", () => {
	const toast = src("../components/ui/toast.tsx");
	assert.match(toast, /const after = \(fn: \(\) => void, ms: number\)/);
	assert.match(toast, /timers\.current = timers\.current\.filter\(\(t\) => t !== handle\)/);
	assert.doesNotMatch(toast, /timers\.current\.push\(setTimeout\(/);
});
