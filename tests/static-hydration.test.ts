/**
 * 01-T169 review fix 2 — a populated snapshot must not mismatch hydration.
 * UI tests use linkedom (never jsdom). The build renders an empty store; the
 * browser has saved data. useSyncExternalStore must render the same empty
 * value for hydration and only then swap in the real snapshot.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToString } from "react-dom/server";

function fakeStorage(version: number, seed: Record<string, unknown>) {
	const values = new Map<string, string>(
		Object.entries(seed).map(([key, data]) => [
			key,
			JSON.stringify({ version, savedAt: 1, data }),
		]),
	);
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => { values.set(key, value); },
		removeItem: (key: string) => { values.delete(key); },
		get length() { return values.size; },
		key: (index: number) => [...values.keys()][index] ?? null,
	};
}

function installGlobals(dom: ReturnType<typeof parseHTML>) {
	const values = { window: dom.window, document: dom.document, navigator: dom.window.navigator };
	const saved = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(values)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	return () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
}

describe("snapshot-first hydration", () => {
	it("renders the prerendered empty value, then the saved data, with no mismatch", async () => {
		// Install localStorage BEFORE the first import: the shared cache binds
		// its storage at module load, exactly as it does in the browser.
		const expectedVersion = 1; // SNAPSHOT_SCHEMA_VERSION, asserted below
		const storage = fakeStorage(expectedVersion, { "lh.snapshot.v1:appearance": "dark" });
		const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
		Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
		const errors: string[] = [];
		const originalError = console.error;
		console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
		try {
			const { useSnapshot } = await import("../src/lib/use-snapshot.ts");
			const { SNAPSHOT_SCHEMA_VERSION } = await import("../src/lib/snapshot-cache.ts");
			assert.equal(SNAPSHOT_SCHEMA_VERSION, expectedVersion, "update the seeded key after a schema bump");
			const { hydrateRoot } = await import("react-dom/client");
			function Probe() {
				const value = useSnapshot<string>("appearance");
				return React.createElement("span", { "data-testid": "value" }, value ?? "factory");
			}

			// The build server has no localStorage: the HTML carries the factory value.
			const serverHtml = renderToString(React.createElement(Probe));
			assert.match(serverHtml, /factory/, "the exported HTML must contain a real shell");

			const dom = parseHTML(`<html><body><div id="root">${serverHtml}</div></body></html>`);
			const restoreGlobals = installGlobals(dom);
			const host = dom.document.getElementById("root")!;
			let root: ReturnType<typeof hydrateRoot> | undefined;
			try {
				await act(async () => { root = hydrateRoot(host as unknown as Element, React.createElement(Probe)); });
				assert.match(host.textContent ?? "", /dark/, "the saved snapshot replaces the shell after hydration");
				const mismatches = errors.filter((line) => /hydrat|did not match|server rendered/i.test(line));
				assert.deepEqual(mismatches, [], `hydration mismatch:\n${errors.join("\n")}`);
				await act(async () => root?.unmount());
			} finally { restoreGlobals(); }
		} finally {
			console.error = originalError;
			if (savedStorage) Object.defineProperty(globalThis, "localStorage", savedStorage);
			else Reflect.deleteProperty(globalThis, "localStorage");
		}
	});

	it("keeps a stable reference until the stored bytes change", async () => {
		const { createSnapshotCache, SNAPSHOT_SCHEMA_VERSION } = await import("../src/lib/snapshot-cache.ts");
		const storage = fakeStorage(SNAPSHOT_SCHEMA_VERSION, { "lh.snapshot.v1:stable": { a: 1 } });
		const cache = createSnapshotCache({ storage });
		const first = cache.peek<{ a: number }>("stable");
		const second = cache.peek<{ a: number }>("stable");
		assert.equal(first, second, "useSyncExternalStore needs referential stability");
		storage.setItem("lh.snapshot.v1:stable", JSON.stringify({ version: SNAPSHOT_SCHEMA_VERSION, savedAt: 2, data: { a: 2 } }));
		assert.notEqual(cache.peek("stable"), first, "a new envelope is a new snapshot");
	});
});
