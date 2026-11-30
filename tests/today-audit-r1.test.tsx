/**
 * 01-AQB-r1 regressions — Today task writes and widget edge cases.
 * UI tests use linkedom (never jsdom); CSS modules are stubbed through a
 * node:module load hook as in the other today-* render tests.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { TodayGroup, TodayTaskView } from "../src/core/today/model.ts";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { TasksCard } = await import("../components/today/tasks-card.tsx");

function dom() {
	const parsed = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, {
		window: parsed.window,
		document: parsed.document,
		Element: parsed.window.Element,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return parsed;
}

const task = (id: string, title = "Buy milk"): TodayTaskView => ({ id, title, done: false, time: null, meta: "" });
const flush = async () => {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
};
/** linkedom has no KeyboardEvent constructor: build an Event and attach the
 *  fields React's synthetic keyboard event reads. */
const key = async (selector: string, init: Record<string, unknown>) => {
	await act(async () => {
		const event = new (globalThis as any).window.Event("keydown", { bubbles: true, cancelable: true });
		for (const [name, value] of Object.entries(init)) Object.defineProperty(event, name, { value });
		document.querySelector(selector)!.dispatchEvent(event);
	});
	await flush();
};
const type = async (selector: string, value: string) => {
	// linkedom does not deliver React's onChange through a synthetic `input`
	// event. Call the React prop directly, as the other linkedom UI tests do.
	await act(async () => {
		const input = document.querySelector(selector) as unknown as Record<string, unknown>;
		assert.ok(input, selector);
		const propsKey = Object.keys(input).find((key) => key.startsWith("__reactProps"));
		assert.ok(propsKey, "React attached props to the input");
		const props = input[propsKey] as { onChange?: (event: { target: { value: string } }) => void };
		props.onChange?.({ target: { value } });
	});
	await flush();
};

it("holding Enter in Add a task issues exactly one POST (event.repeat is ignored)", async () => {
	const d = dom();
	const posts: string[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		posts.push(String(init?.method));
		return { ok: true, json: async () => ({ task: task("server"), synced: true }) } as Response;
	}) as typeof fetch;
	const host = d.document.createElement("div");
	d.document.body.appendChild(host);
	const root = createRoot(host);
	try {
		await act(async () => {
			root.render(<TasksCard date="2026-11-30" today="2026-11-30" groups={[]} synced total={0} done={0} onAdded={() => {}} onPatched={() => {}} />);
		});
		await type('[data-testid="tasks-add-input"]', "Buy milk");
		await key('[data-testid="tasks-add-input"]', { key: "Enter", repeat: true });
		assert.equal(posts.length, 0, "auto-repeat must not create tasks");
		await key('[data-testid="tasks-add-input"]', { key: "Enter", repeat: false });
		assert.equal(posts.filter((m) => m === "POST").length, 1);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
});

it("a confirmed added task is not retained across a refetch that drops it", () => {
	const src = readFileSync(new URL("../components/today/tasks-card.tsx", import.meta.url), "utf8");
	// `retain(saved.task, ...)` must be followed by the same confirmed-write
	// release the tick path uses; `mergeRetainedTasks` re-folds every retained
	// view into each quiet refetch, so a leaked entry resurrects a deleted task.
	const retainedCalls = src.match(/retained\.current\.delete\(/g) ?? [];
	assert.ok(retainedCalls.length >= 2, "both add and tick release a confirmed retained view");
	assert.match(src, /retain\(saved\.task, null\);[\s\S]{0,300}if \(saved\.synced !== false\) retained\.current\.delete\(saved\.task\.id\)/,
		"the added task is released once the server confirms it");
});

it("write callbacks carry the date the write was issued on", async () => {
	dom();
	const d = (globalThis as any).document as Document;
	const seen: string[] = [];
	const originalFetch = globalThis.fetch;
	let call = 0;
	globalThis.fetch = (async () => {
		call += 1;
		return { ok: true, json: async () => ({ task: task(`s${call}`), synced: true }) } as Response;
	}) as typeof fetch;
	const host = d.createElement("div");
	d.body.appendChild(host);
	const root = createRoot(host);
	try {
		await act(async () => {
			root.render(<TasksCard date="2026-11-30" today="2026-11-30" groups={[]} synced total={0} done={0}
				onAdded={(_t, writeDate) => seen.push(writeDate)} onPatched={(_t, writeDate) => seen.push(writeDate)} />);
		});
		await type('[data-testid="tasks-add-input"]', "One");
		await key('[data-testid="tasks-add-input"]', { key: "Enter", repeat: false });
		assert.deepEqual(seen, ["2026-11-30"]);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
});

it("holding Space on a task row issues exactly one PATCH", async () => {
	const d = dom();
	const patches: string[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		patches.push(String(init?.method));
		return { ok: true, json: async () => ({ task: task("t1"), synced: true }) } as Response;
	}) as typeof fetch;
	const host = d.document.createElement("div");
	d.document.body.appendChild(host);
	const root = createRoot(host);
	const groups: TodayGroup[] = [{
		categoryId: null, name: "Uncategorized", color: "", tasks: [task("t1")],
	}];
	try {
		await act(async () => {
			root.render(<TasksCard date="2026-11-30" today="2026-11-30" groups={groups} synced total={1} done={0} onAdded={() => {}} onPatched={() => {}} />);
		});
		await key('[data-testid="today-task-row"]', { key: " ", repeat: true });
		assert.equal(patches.length, 0, "key auto-repeat must not toggle the task again");
		await key('[data-testid="today-task-row"]', { key: " ", repeat: false });
		assert.deepEqual(patches, ["PATCH"]);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
});

it("Settings and sidebar keyboard guards do not swallow unrelated keys", () => {
	const menu = readFileSync(new URL("../components/settings/model-menu.tsx", import.meta.url), "utf8");
	assert.match(menu, /if \(families === undefined\) \{\s*if \(e\.key === "ArrowDown" \|\| e\.key === "ArrowUp" \|\| e\.key === "Enter"\) \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*\}/,
		"a pending font enumeration claims arrow/Enter keys instead of leaking them to the dialog");
	const sidebar = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
	assert.match(sidebar, /Number\.isFinite\(Date\.parse\(\(c as ChatListItem\)\.updatedAt\)\)/,
		"a chat row without a valid timestamp is rejected before sessionMeta renders it");
	assert.doesNotMatch(sidebar, /setItem\(STORAGE_KEY, "0"\)[\s\S]{0,160}expandWindow\(\)/,
		"opening the drawer at a narrow width must not invert the saved preference");
});

it("TodayScreen only folds a response into data for the write's own date", () => {
	const src = readFileSync(new URL("../components/today/today-screen.tsx", import.meta.url), "utf8");
	assert.match(src, /previous\.data\?\.date === writeDate/, "onAdded/onPatched must be date-aware");
	const card = readFileSync(new URL("../components/today/tasks-card.tsx", import.meta.url), "utf8");
	assert.match(card, /onAdded\(saved\.task, writeDate\)/, "the card passes the date the write was issued on");
});

it("picture aspect hint writes a concrete layout size so React re-renders", () => {
	const src = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
	assert.match(src, /if \(current\.sizes\[id\] !== undefined\) return current;[\s\S]{0,200}widgetLayoutReducer\(current, \{ type: "resize", id, size \}\)/,
		"an explicit size wins; otherwise the aspect hint is a concrete resize, not a registry-only mutation");
});

it("ambient canvases assume visibility when IntersectionObserver is absent", () => {
	const shared = readFileSync(new URL("../components/today/widgets/shared.ts", import.meta.url), "utf8");
	const rain = readFileSync(new URL("../components/today/widgets/rain-widget.tsx", import.meta.url), "utf8");
	assert.match(shared, /visible: typeof IntersectionObserver === "undefined"/);
	assert.match(rain, /useRef\(typeof IntersectionObserver === "undefined"\)/);
});
