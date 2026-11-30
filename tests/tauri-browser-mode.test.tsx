/**
 * T4 — browser mode has NO window.lh bridge.
 *
 * The renderer deliberately feature-detects the bridge everywhere; this file
 * pins both halves of that contract using the real pure helpers:
 *   - a clean browser window has no `lh`, so capture/power fall back;
 *   - when a bridge IS injected (Electron/Tauri desktop), its push, snapshot
 *     and unsubscribe semantics still win over the fallbacks.
 * The Tauri-source guard is skipped while T1/T2's bridge does not exist.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

import { canCaptureScreen, captureScreenFrame } from "../components/screen-capture.ts";
import { subscribePowerState } from "../components/power-mode.ts";
import type { PowerState } from "../src/core/power.ts";

type Lh = NonNullable<Window["lh"]>;
const globals = new Map<string, PropertyDescriptor | undefined>();

/** Install a fresh, bridge-free browser-like window (linkedom, as elsewhere in
 *  this suite). Every global is restored in afterEach so tests stay isolated. */
function browser(overrides: Record<string, unknown> = {}) {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	const values: Record<string, unknown> = {
		window: dom.window,
		document: dom.document,
		navigator: { userAgent: "browser" },
		...overrides,
	};
	for (const [key, value] of Object.entries(values)) {
		if (!globals.has(key)) globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	return dom;
}

const setBridge = (bridge: Lh) => { (window as Window & { lh?: Lh }).lh = bridge; };
const clearBridge = () => {
	if (typeof window !== "undefined") delete (window as Window & { lh?: Lh }).lh;
};

afterEach(() => {
	clearBridge();
	for (const [key, descriptor] of globals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globalThis, key);
	}
	globals.clear();
});

describe("browser mode has no bridge", () => {
	it("a clean browser window has no window.lh and capture is unavailable without any API", () => {
		browser();
		assert.equal("lh" in window, false);
		assert.equal((window as Window & { lh?: Lh }).lh, undefined);
		assert.equal(canCaptureScreen(), false);
	});

	it("without a bridge, screen capture uses the browser display picker", async () => {
		let prompted = false;
		browser({ navigator: {
			userAgent: "browser",
			mediaDevices: { getDisplayMedia: async () => { prompted = true; throw new Error("test gesture cancelled"); } },
		} });
		assert.equal(canCaptureScreen(), true, "getDisplayMedia is the browser fallback");
		await assert.rejects(captureScreenFrame(), /test gesture cancelled/);
		assert.equal(prompted, true, "the native bridge was never invoked");
	});

	it("without a bridge, power subscription uses the Battery API and detaches", async () => {
		const listeners = new Map<string, Set<() => void>>();
		const battery = {
			charging: false,
			addEventListener(type: string, listener: () => void) {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(listener);
			},
			removeEventListener(type: string, listener: () => void) { listeners.get(type)?.delete(listener); },
		};
		browser({ navigator: { userAgent: "browser", getBattery: async () => battery } });
		const states: PowerState[] = [];
		const off = subscribePowerState((state) => states.push(state));
		await Promise.resolve();
		await Promise.resolve();
		assert.deepEqual(states, ["battery"], "a discharging battery is the browser-only truth");
		assert.equal(listeners.get("chargingchange")?.size, 1);
		assert.equal(listeners.get("levelchange")?.size, 1);
		off();
		assert.equal(listeners.get("chargingchange")?.size, 0, "unsubscribe detaches both listeners");
		assert.equal(listeners.get("levelchange")?.size, 0);
	});

	it("with neither bridge nor Battery API, power subscription is an inert no-op", async () => {
		browser({ navigator: { userAgent: "browser" } });
		const states: PowerState[] = [];
		const off = subscribePowerState((state) => states.push(state));
		await Promise.resolve();
		assert.deepEqual(states, []);
		assert.equal(typeof off, "function");
		off();
	});
});

describe("desktop bridge semantics (the shape Tauri must reproduce)", () => {
	it("captureScreen on the bridge wins over getDisplayMedia", async () => {
		browser();
		let native = 0;
		setBridge({ expandWindow() {}, captureScreen: async () => { native += 1; return "data:image/png;base64,AA"; } });
		assert.equal(canCaptureScreen(), true);
		assert.equal(await captureScreenFrame(), "data:image/png;base64,AA");
		assert.equal(native, 1);
	});

	it("power snapshot covers first paint, live pushes win, and unsubscribe is forwarded", async () => {
		let pushed: ((state: PowerState) => void) | undefined;
		let detached = 0;
		browser({ navigator: { userAgent: "browser" } });
		setBridge({
			expandWindow() {},
			onPowerState(cb) { pushed = cb; return () => { detached += 1; pushed = undefined; }; },
			getPowerState: async () => "battery",
		});
		const states: PowerState[] = [];
		const off = subscribePowerState((state) => states.push(state));
		await Promise.resolve();
		await Promise.resolve();
		assert.deepEqual(states, ["battery"], "snapshot reaches a late subscriber");
		pushed?.("power");
		assert.deepEqual(states, ["battery", "power"], "a live push is newer than the snapshot");
		pushed?.("battery");
		off();
		pushed?.("power");
		assert.deepEqual(states, ["battery", "power", "battery"], "no pushes after unsubscribe");
		assert.equal(detached, 1);
	});

	it("Tauri web mode gates window.lh behind a Tauri runtime (skipped if source is absent)", (t) => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		const sources: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				if (["node_modules", ".git", ".next", "dist", "tests", "electron"].includes(entry.name)) continue;
				const full = join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (entry.isFile() && /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)
					&& /__TAURI_INTERNALS__|@tauri-apps\/api|\blh\s*:\s*\{/.test(readFileSync(full, "utf8"))) sources.push(full);
			}
		};
		walk(root);
		if (sources.length === 0) return t.skip("GAP: Tauri bridge source not present yet — web-mode guard is unverifiable");
		for (const file of sources) {
			assert.match(readFileSync(file, "utf8"), /__TAURI_INTERNALS__|isTauri\(\)|__TAURI__/,
				`${file} must gate bridge injection on a real Tauri runtime`);
		}
	});
});
