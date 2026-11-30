/**
 * Product-polish regressions for the Today shell: a date change must never
 * paint yesterday's month/tasks under tomorrow's heading, and load/error
 * states must be announced. Uses the same linkedom + createRoot harness as
 * today-screen.test.tsx (CSS modules are stubbed with a node:module hook).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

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

const { TodayScreen } = await import("../components/today/today-screen.tsx");
const { localDateISO } = await import("../src/core/today/date.ts");
const { firstDayOfAdjacentMonth } = await import("../src/core/today/calendar.ts");

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
});

type Deferred = { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void };
const deferred = (): Deferred => {
	let resolve: (value: unknown) => void = () => {};
	let reject: (error: unknown) => void = () => {};
	const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
};

/** A payload the UI can render: the month follows the requested date. */
function payload(date: string) {
	return {
		date,
		synced: false,
		groups: [{ categoryId: null, name: "Uncategorized", color: "", tasks: [{ id: `t-${date}`, title: `Task ${date}`, done: false, time: null, meta: "" }] }],
		month: { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), marks: {}, counts: {} },
		comingUp: [],
		widgets: { readiness: null, cardsDue: null, nextExam: null, continue: null, leastRead: null },
	};
}

async function flush() {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}

async function click(selector: string) {
	await act(async () => {
		document.querySelector(selector)!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await flush();
}

const slotText = (name: string): string => document.querySelector(`[data-testid="today-${name}-slot"]`)?.textContent ?? "";
const statusCount = (): number => document.querySelectorAll('[data-testid="today-calendar-slot"] [role="status"]').length;

function mount(): { root: Root; host: HTMLElement } {
	const host = document.createElement("div");
	document.body.appendChild(host);
	return { root: createRoot(host), host };
}

async function unmount(r: { root: Root; host: HTMLElement }) {
	await act(async () => { r.root.unmount(); });
	r.host.remove();
}

describe("Today loading and date-change states", () => {
	it("renders a real empty state immediately and never shows the previous month while a new date loads", async () => {
		const originalFetch = globalThis.fetch;
		const pending = new Map<string, Deferred>();
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://localhost");
			if (!url.pathname.endsWith("/api/today")) return { ok: false, status: 404 } as Response;
			const date = url.searchParams.get("date") ?? "";
			const d = deferred();
			pending.set(date, d);
			return { ok: true, json: () => d.promise } as Response;
		}) as typeof fetch;

		const r = mount();
		try {
			await act(async () => { r.root.render(<TodayScreen initialConfigured={false} />); });
			await flush();
			assert.equal(statusCount(), 0, "no loading status is ever shown");
			assert.equal(slotText("calendar").includes("Loading"), false);
			assert.ok(slotText("tasks").includes("Nothing planned."), "an unfetched date is a real empty state, not a blank panel");
			assert.ok(document.querySelector('[data-testid="tasks-add-input"]'), "the empty state keeps its add affordance");
			assert.ok(document.querySelector('[data-testid="widget-rail"]'), "the rail renders real tiles, not an empty slot");

			const today = localDateISO();
			await act(async () => { pending.get(today)!.resolve(payload(today)); });
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${today}`));
			assert.equal(statusCount(), 0);

			const nextMonth = firstDayOfAdjacentMonth(today, 1);
			// A click selects the new date immediately; the response is held back.
			await act(async () => {
				document.querySelector('[aria-label="Next month"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			await flush();
			assert.equal(statusCount(), 0, "a date change never shows a loading status");
			assert.equal(slotText("calendar").includes("Loading"), false);
			assert.ok(slotText("tasks").includes("Nothing planned."), "the new date renders its real empty state on the same frame");
			assert.equal(slotText("tasks").includes(`Task ${today}`), false, "the old date's tasks must not flash");

			await act(async () => { pending.get(nextMonth)!.resolve(payload(nextMonth)); });
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${nextMonth}`));
			assert.equal(statusCount(), 0);
		} finally {
			await unmount(r);
			globalThis.fetch = originalFetch;
		}
	});

	it("restores a visited date from the local snapshot before its refetch resolves", async () => {
		const originalFetch = globalThis.fetch;
		const pending = new Map<string, Deferred>();
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://localhost");
			if (!url.pathname.endsWith("/api/today")) return { ok: false, status: 404 } as Response;
			const date = url.searchParams.get("date") ?? "";
			const d = deferred();
			pending.set(date, d);
			return { ok: true, json: () => d.promise } as Response;
		}) as typeof fetch;
		const r = mount();
		try {
			await act(async () => { r.root.render(<TodayScreen initialConfigured={false} />); });
			await flush();
			const today = localDateISO();
			const next = firstDayOfAdjacentMonth(today, 1);
			await act(async () => { pending.get(today)!.resolve(payload(today)); });
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${today}`));

			await click('[aria-label="Next month"]');
			await act(async () => { pending.get(next)!.resolve(payload(next)); });
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${next}`));

			// Going back paints the cached snapshot synchronously, while the
			// quiet refetch for today is still in flight.
			await act(async () => {
				document.querySelector('[aria-label="Today"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${today}`), "the cached date is back on screen immediately");
			assert.equal(slotText("tasks").includes(`Task ${next}`), false);
			assert.equal(slotText("tasks").includes("Loading"), false);
			assert.equal(statusCount(), 0);
			await act(async () => { pending.get(today)!.resolve(payload(today)); });
			await flush();
		} finally {
			await unmount(r);
			globalThis.fetch = originalFetch;
		}
	});

	it("announces an initial failure as an alert, without inventing data", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => ({ ok: false, status: 503 } as Response)) as typeof fetch;
		const r = mount();
		try {
			await act(async () => { r.root.render(<TodayScreen initialConfigured={false} />); });
			await flush();
			assert.equal(document.querySelectorAll('[data-testid="today-calendar-slot"] [role="alert"]').length, 1);
			assert.equal(slotText("calendar").includes("Loading"), false);
			assert.equal(slotText("calendar").includes("Today request failed (503)."), true);
		} finally {
			await unmount(r);
			globalThis.fetch = originalFetch;
		}
	});

	it("ignores a late response from a superseded request", async () => {
		const originalFetch = globalThis.fetch;
		const pending: Deferred[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (!new URL(String(input), "http://localhost").pathname.endsWith("/api/today")) {
				return { ok: false, status: 404 } as Response;
			}
			const d = deferred();
			pending.push(d);
			return { ok: true, json: () => d.promise } as Response;
		}) as typeof fetch;
		const r = mount();
		try {
			await act(async () => { r.root.render(<TodayScreen initialConfigured={false} />); });
			await flush();
			const today = localDateISO();
			const next = firstDayOfAdjacentMonth(today, 1);
			await act(async () => { pending[0]!.resolve(payload(today)); });
			await flush();
			// Two requests are then in flight before either resolves.
			await act(async () => {
				document.querySelector('[aria-label="Next month"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			await flush();
			await act(async () => {
				document.querySelector('[aria-label="Today"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			await flush();
			assert.equal(pending.length, 3);

			await act(async () => { pending[2]!.resolve(payload(today)); });
			await flush();
			await act(async () => { pending[1]!.resolve(payload(next)); });
			await flush();
			assert.ok(slotText("tasks").includes(`Task ${today}`), "the newest response wins");
			assert.equal(slotText("tasks").includes(`Task ${next}`), false, "a stale response cannot replace it");
		} finally {
			await unmount(r);
			globalThis.fetch = originalFetch;
		}
	});
});
