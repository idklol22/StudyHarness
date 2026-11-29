/**
 * T65/T89 review regressions — the card shows a single completed row across
 * the quiet refetch (GET now includes done rows), its count reads the rendered
 * rows, only the final row in the whole list loses its bottom border, and rows
 * do not pose as clickable.
 *
 * tsx uses the classic JSX transform, so `React` must be a resolvable global;
 * CSS modules are stubbed with a node:module load hook (as in the T64 test).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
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

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const view = (id: string, done = false): TodayTaskView => ({
	id, title: `Task ${id}`, done, time: null, meta: "",
});

const fixture = (): TodayGroup[] => [
	{ categoryId: "c1", name: "Study", color: "var(--color-foreground)", tasks: ["a", "b", "c", "d"].map((id) => view(id)) },
	{ categoryId: null, name: "Uncategorized", color: "", tasks: ["e", "f", "g"].map((id) => view(id)) },
];

/** What GET /api/today sends after the tick: the done row is included. */
const withDone = (groups: TodayGroup[], id: string): TodayGroup[] =>
	groups.map((group) => ({
		...group,
		tasks: group.tasks.map((task) => task.id === id ? { ...task, done: true } : task),
	}));

async function flush(): Promise<void> {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}
async function click(selector: string): Promise<void> {
	await act(async () => {
		document.querySelector(selector)!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await flush();
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-testid="today-task-row"]')];
const count = (): string | undefined => document.querySelector<HTMLElement>('[data-testid="tasks-count"]')?.textContent;
const rowFor = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-task-id="${id}"]`);
const titleOf = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-task-id="${id}"] > span`);

/** Tick "a", then let a refetch land with all 7 rows including the done one;
 *  the client must show it once and report "1 of 7" in both sync states. */
async function tickThenRefetch(synced: boolean): Promise<void> {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		assert.equal(init?.method, "PATCH");
		return { ok: true, json: async () => ({ task: view("a", true), synced }) } as Response;
	}) as typeof fetch;

	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	const patched: { task: TodayTaskView | null } = { task: null };
	const render = (groups: TodayGroup[], offline: boolean): void => {
		root.render(
			<TasksCard
				date="2026-11-26"
				today="2026-11-26"
				groups={groups}
				synced={!offline}
				total={7}
				done={0}
				onAdded={() => {}}
				onPatched={(task) => { patched.task = task; }}
			/>,
		);
	};
	try {
		await act(async () => { render(fixture(), false); });
		await flush();
		assert.equal(rows().length, 7);
		assert.equal(count(), "0 of 7");

		await click('[data-task-id="a"] [role="checkbox"]');
		assert.equal(patched.task?.id, "a", "the server task came back through onPatched");
		assert.equal(count(), "1 of 7", "the header follows the optimistic row, not the stale props");
		assert.match(titleOf("a")!.className, /line-through/);

		const refetched = withDone(fixture(), "a");
		assert.equal(refetched.reduce((sum, group) => sum + group.tasks.length, 0), 7);
		await act(async () => { render(refetched, !synced); });
		await flush();

		assert.equal(rows().length, 7, "the API's done row merges with the retained view");
		const ids = rows().map((row) => row.getAttribute("data-task-id"));
		assert.equal(new Set(ids).size, ids.length, "no row id is duplicated after the refetch");
		assert.ok(rowFor("a"), "row a is still rendered");
		assert.match(titleOf("a")!.className, /line-through/);
		assert.equal(rowFor("a")!.querySelector("[role=checkbox]")!.getAttribute("aria-checked"), "true");
		assert.equal(count(), "1 of 7");
		const offline = document.querySelector<HTMLElement>('[data-testid="tasks-offline"]');
		assert.equal(offline ? offline.textContent : null, synced ? null : "Offline");
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
}

it("keeps a ticked row and 1 of 7 across a refetch that includes it (synced write)", async () => {
	await tickThenRefetch(true);
});

it("keeps a ticked row and 1 of 7 across a refetch that includes it (offline synced:false write)", async () => {
	await tickThenRefetch(false);
});

it("lets a confirmed server row win over the retained optimistic view on a later refetch", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async () => ({ ok: true, json: async () => ({ task: view("a", true), synced: true }) } as Response)) as typeof fetch;
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	try {
		await act(async () => {
			root.render(
				<TasksCard
					date="2026-11-26"
					today="2026-11-26"
					groups={fixture()}
					synced
					total={7}
					done={0}
					onAdded={() => {}}
					onPatched={() => {}}
				/>,
			);
		});
		await flush();
		await click('[data-task-id="a"] [role="checkbox"]');
		assert.match(titleOf("a")!.className, /line-through/, "the optimistic tick shows immediately");

		// Another device unticked the task; the next GET is authoritative now
		// that the hub confirmed our original write.
		await act(async () => {
			root.render(
				<TasksCard
					date="2026-11-26"
					today="2026-11-26"
					groups={fixture()}
					synced
					total={7}
					done={0}
					onAdded={() => {}}
					onPatched={() => {}}
				/>,
			);
		});
		await flush();
		assert.doesNotMatch(titleOf("a")!.className, /line-through/, "a stale retained view must not win");
		assert.equal(rowFor("a")!.querySelector("[role=checkbox]")!.getAttribute("aria-checked"), "false");
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
});

it("borders every row but the final one and keeps group order and the specified affordances", async () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	const groups: TodayGroup[] = [
		{ categoryId: "c1", name: "Study", color: "var(--color-foreground)", tasks: [view("a"), view("b")] },
		{ categoryId: null, name: "Uncategorized", color: "", tasks: [view("e"), view("f")] },
	];
	try {
		await act(async () => {
			root.render(
				<TasksCard
					date="2026-11-26"
					today="2026-11-26"
					groups={groups}
					synced
					total={4}
					done={0}
					onAdded={() => {}}
					onPatched={() => {}}
				/>,
			);
		});
		await flush();

		const all = rows();
		assert.equal(all.length, 4);
		assert.deepEqual(
			[...document.querySelectorAll('[data-testid="today-task-group"]')].map((group) => group.getAttribute("data-category")),
			["c1", ""],
		);
		for (const row of all.slice(0, -1)) {
			assert.match(row.className, /border-b border-border/);
			assert.doesNotMatch(row.className, /last:border-b-0/, "a group's last row still has a border");
		}
		assert.match(all.at(-1)!.className, /last:border-b-0/, "only the last row of the whole list drops its border");
		for (const row of all) {
			assert.doesNotMatch(row.className, /cursor-pointer/, "rows do not advertise a click");
			assert.match(row.querySelector("[role=checkbox]")!.className, /cursor-pointer/, "the checkbox stays clickable");
		}
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});
