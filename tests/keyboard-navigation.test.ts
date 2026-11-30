/**
 * T76 — app navigation shortcuts and the settings URL entry point.
 * The registry is pure, so its binding table needs no DOM; the two dispatcher
 * cases and the settings route/one-shot flag are pinned at the source seam
 * that makes them work.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	actionForBinding,
	bindingForAction,
	formatBinding,
	IS_MAC,
	KEYBOARD_ACTIONS,
} from "../src/core/keyboard.ts";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
/** The text of one `case "x":` block, up to the next case/default label. */
const caseBody = (code: string, action: string) => {
	const start = code.indexOf(`case "${action}":`);
	assert.notEqual(start, -1, `missing case ${action}`);
	const rest = code.slice(start + `case "${action}":`.length);
	const end = rest.search(/\n\s*(?:case |default:)/);
	return end === -1 ? rest : rest.slice(0, end);
};

describe("T76 app-navigation bindings", () => {
	it("alt+1 and alt+2 are the global Today/Subjects actions with the required labels", () => {
		assert.equal(actionForBinding("alt+1"), "go-today");
		assert.equal(actionForBinding("alt+2"), "go-subjects");
		assert.equal(bindingForAction("go-today"), "alt+1");
		assert.equal(bindingForAction("go-subjects"), "alt+2");
		assert.deepEqual(
			KEYBOARD_ACTIONS.filter((a) => a.id === "go-today" || a.id === "go-subjects").map(
				(a) => [a.id, a.label, a.scope, a.binding],
			),
			[
				["go-today", "Go to Today", "global", "alt+1"],
				["go-subjects", "Go to Subjects", "global", "alt+2"],
			],
		);
		assert.equal(formatBinding("alt+1"), `${IS_MAC ? "⌥" : "Alt+"}1`);
		assert.equal(formatBinding("alt+2"), `${IS_MAC ? "⌥" : "Alt+"}2`);
	});

	it("the retired Alt session cycle stays retired; FIX D owns bare Alt+↑/↓ for panes", () => {
		// Alt+↑/↓ are no longer session-cycle keys: FIX D uses bare Alt+Arrow
		// to move the focused pane, so stacked-window focus moved to
		// Alt+Shift+↑/↓ (T154). Alt+Enter still binds to nothing.
		assert.equal(actionForBinding("alt+arrowup"), "ws-pane-move-up");
		assert.equal(actionForBinding("alt+arrowdown"), "ws-pane-move-down");
		assert.equal(actionForBinding("alt+shift+arrowup"), "ws-focus-prev-window");
		assert.equal(actionForBinding("alt+shift+arrowdown"), "ws-focus-next-window");
		assert.equal(actionForBinding("alt+enter"), undefined, "alt+enter still binds to nothing");
		assert.equal(actionForBinding("mod+alt+1"), "ws-focus-1");
		assert.equal(actionForBinding("mod+alt+2"), "ws-focus-2");
		assert.equal(bindingForAction("ws-focus-1"), "mod+alt+1");
		assert.equal(bindingForAction("ws-focus-2"), "mod+alt+2");

		// Out-of-scope bindings must not be stolen by T76. AH owns Ctrl+K:
		// it opens the search palette, with the model picker on Ctrl+Shift+K.
		assert.equal(actionForBinding("mod+k"), "open-search-palette", "lane AH keeps Ctrl+K for search");
		assert.equal(actionForBinding("mod+shift+k"), "open-model-picker", "lane AH keeps Ctrl+Shift+K for the model picker");
		assert.equal(actionForBinding("mod+b"), "toggle-sidebar");
		assert.equal(actionForBinding("mod+shift+f"), "sessions-search");
		assert.equal(actionForBinding("mod+g"), "jump-graph");
		assert.equal(actionForBinding("mod+,"), "open-settings");
	});

	it("the dispatcher routes both chords through router.push and claims the key", () => {
		const code = source("../components/keyboard-shortcuts.tsx");
		const today = caseBody(code, "go-today");
		const subjects = caseBody(code, "go-subjects");
		assert.match(today, /preventDefault\(\)/);
		assert.match(today, /router\.push\("\/"\)/);
		assert.match(subjects, /preventDefault\(\)/);
		assert.match(subjects, /router\.push\("\/subjects"\)/);
		assert.match(code, /if \(typing && !\(e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey\)\) return;/, "Alt chords stay admitted");
	});
});

describe("/settings URL entry point", () => {
	it("redirects to /chat/new?settings=1 on the client (exportable shell)", () => {
		assert.match(source("../app/settings/page.tsx"), /<SettingsScreen\b/);
		assert.match(source("../components/static/screens.tsx"), /router\.replace\("\/chat\/new\?settings=1"\)/);
	});

	it("consumes the flag once after mount, calls open(), and strips the query", () => {
		const code = source("../components/settings/settings-dialog.tsx");
		assert.match(code, /url\.searchParams\.get\("settings"\) !== "1"/);
		assert.match(code, /urlSettingsConsumed\.current/);
		assert.match(code, /open\(\);/);
		assert.match(code, /url\.searchParams\.delete\("settings"\)/);
		assert.match(code, /history\.replaceState/);
		assert.match(code, /useEffect\(\(\) => \{[\s\S]*?settings[\s\S]*?\}, \[open\]\);/, "the one-shot effect is mounted once");
	});
});
