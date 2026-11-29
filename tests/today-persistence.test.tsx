/**
 * Persistence polish: notes flush on tab hide (not just after the debounce or
 * unmount), the focus timer restarts from zero, and the rain tile ignores a
 * response that belongs to a previously selected day.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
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

const { writeNote } = await import("../components/today/widgets/notes-widget.tsx");
const { focusStartSeconds } = await import("../components/today/widget-rail.tsx");
const { RainWidget } = await import("../components/today/widgets/rain-widget.tsx");
const notesSource = readFileSync(new URL("../components/today/widgets/notes-widget.tsx", import.meta.url), "utf8");
const railSource = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const rainSource = readFileSync(new URL("../components/today/widgets/rain-widget.tsx", import.meta.url), "utf8");

describe("notes persistence", () => {
	it("writes through one key and survives a denied store", () => {
		const writes: Array<[string, string]> = [];
		const target = {
			getItem: () => "",
			setItem: (key: string, value: string) => { writes.push([key, value]); },
		};
		writeNote("first", target);
		writeNote("second", target);
		assert.deepEqual(writes, [
			["lh.widget.notes", "first"],
			["lh.widget.notes", "second"],
		]);
		const denied = {
			getItem: () => "",
			setItem: () => { throw new Error("quota exceeded"); },
		};
		assert.doesNotThrow(() => writeNote("lost", denied));
	});

	it("flushes on pagehide and on a hidden tab, not only on unmount", () => {
		assert.match(notesSource, /addEventListener\?.\("pagehide", flush\)/);
		assert.match(notesSource, /document\.hidden\) flush\(\)/);
		assert.match(notesSource, /removeEventListener\?.\("pagehide", flush\)/);
	});
});

describe("focus timer", () => {
	it("resumes a running countdown and restarts a finished one", () => {
		assert.equal(focusStartSeconds(0), 1500);
		assert.equal(focusStartSeconds(-5), 1500);
		assert.equal(focusStartSeconds(Number.NaN), 1500);
		assert.equal(focusStartSeconds(42), 42);
		assert.match(railSource, /const remaining = focusStartSeconds\(seconds\);/);
	});

	it("still labels the countdown as a timer for assistive tech", () => {
		assert.match(railSource, /data-testid="focus-timer" role="timer" aria-live="off"/);
	});
});

describe("rain data freshness", () => {
	it("guards a late response with the selected date", () => {
		assert.match(rainSource, /dateRef\.current === date/);
		assert.match(rainSource, /const dateRef = useRef\(date\)/);
	});

	it("does not overwrite current counts with a superseded response", async () => {
		const dom = parseHTML("<html><body></body></html>");
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		if (typeof dom.window.setTimeout !== "function") dom.window.setTimeout = setTimeout;
		if (typeof dom.window.clearTimeout !== "function") dom.window.clearTimeout = clearTimeout;

		type Deferred = { promise: Promise<unknown>; resolve: (value: unknown) => void };
		const pending: Deferred[] = [];
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			let resolve: (value: unknown) => void = () => {};
			const promise = new Promise<unknown>((yes) => { resolve = yes; });
			pending.push({ promise, resolve });
			return { ok: true, json: () => promise } as Response;
		}) as typeof fetch;

		const payload = (count: number) => ({
			month: { year: 2026, month: 11, counts: { "2026-11-25": count } },
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => { root.render(<RainWidget date="2026-11-25" />); });
			await act(async () => { pending[0]!.resolve(payload(2)); });
			await flush();
			assert.equal(document.querySelector('[aria-label="Gust the rain"]')?.textContent?.includes("2"), true);

			// A new date starts a new request; the old one is still in flight.
			await act(async () => { root.render(<RainWidget date="2026-11-26" />); });
			await flush();
			assert.equal(pending.length >= 2, true);
			await act(async () => { pending[pending.length - 1]!.resolve(payload(2)); });
			await flush();
			await act(async () => { pending[0]!.resolve(payload(9)); });
			await flush();
			const label = document.querySelector('[aria-label="Gust the rain"]')?.textContent ?? "";
			assert.equal(label.includes("9"), false, "a stale response cannot change the weekly total");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
			globalThis.fetch = originalFetch;
		}
	});

	async function flush() {
		await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
	}
});
