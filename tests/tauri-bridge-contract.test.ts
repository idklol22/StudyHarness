/**
 * T4 — pin the desktop bridge contract that the Tauri port must reproduce.
 *
 * Everything here is a pure source-string check: it imports no Electron, no
 * Tauri runtime, and no renderer module. The Electron side (`preload.cjs`,
 * `main.cjs`, the `Window["lh"]` type in `sidebar.tsx`) is asserted
 * unconditionally; Tauri-side assertions are SKIPPED with an explicit gap
 * reason while T1/T2's source is absent. When those files land, the same
 * assertions start enforcing parity without changing this test.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
const sorted = (values: readonly string[]) => [...values].sort();

/** Exact top-level keys of an object literal, derived from source text.
 *  `indentTabs` selects the indentation level that counts as top level for
 *  that literal (1 in preload.cjs, 3 inside the global Window declaration). */
function objectLiteralKeys(source: string, marker: string, indentTabs: number): string[] {
	const markerAt = source.indexOf(marker);
	assert.notEqual(markerAt, -1, `marker not found in source: ${marker}`);
	const open = source.indexOf("{", markerAt);
	assert.notEqual(open, -1, `object literal not found after marker: ${marker}`);
	let depth = 1;
	let close = open + 1;
	let quote: string | null = null;
	for (; close < source.length && depth > 0; close += 1) {
		const ch = source[close];
		if (quote) {
			if (ch === "\\") { close += 1; continue; }
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
		if (ch === "/" && source[close + 1] === "/") {
			const lineEnd = source.indexOf("\n", close);
			if (lineEnd === -1) break;
			close = lineEnd;
			continue;
		}
		if (ch === "{") depth += 1;
		else if (ch === "}") depth -= 1;
	}
	const body = source.slice(open + 1, close - 1);
	const pattern = new RegExp(`^\\t{${indentTabs}}([A-Za-z_$][\\w$]*)\\??\\s*[:[]`, "gm");
	return [...body.matchAll(pattern)].map((match) => match[1]!).sort();
}

function walkFiles(dir: string, extension: RegExp): string[] {
	const found: string[] = [];
	const skip = new Set(["node_modules", ".git", ".next", "dist", "coverage", ".vitest-cache"]);
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (skip.has(entry.name)) continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...walkFiles(full, extension));
		else if (entry.isFile() && extension.test(entry.name)) found.push(full);
	}
	return found;
}

const quotedChannels = (source: string) => [...new Set([...source.matchAll(/["'](lh:[a-z0-9:+-]+)["']/g)].map((match) => match[1]!))].sort();
const bridgeKeyPattern = (key: string) => new RegExp(`\\b${key}\\b`);

// Contract derived from electron/preload.cjs + components/sidebar.tsx.
const BRIDGE_KEYS = [
	"platform", "getPathForFile", "chooseAttachmentFolder", "captureScreen",
	"subscriptionTransport", "openSubscriptionBrowser", "chatgpt", "subscriptions",
	"expandWindow", "setAppearance", "onZoom", "getZoom", "onPowerState",
	"getPowerState", "onUpdateStatus", "installUpdate", "getUpdateState",
	"checkForUpdates", "getOpenAtLogin", "setOpenAtLogin", "onOpenSettings",
] as const;
const CHATGPT_KEYS = ["status", "login", "cancel", "select", "disconnect", "logout", "consent", "onChange"] as const;
const SUBSCRIPTION_KEYS = ["status", "login", "cancel", "respond", "open", "retry", "disconnect", "consent", "onChange"] as const;
const CHANNELS = [
	"lh:attachment:pick", "lh:capture-screen", "lh:subscriptions:web-browser",
	"lh:chatgpt:control", "lh:chatgpt:changed", "lh:subscriptions:control",
	"lh:subscriptions:changed", "lh:expand-window", "lh:appearance", "lh:zoom",
	"lh:zoom:get", "lh:power-state", "lh:power:get", "lh:update-status",
	"lh:update-install", "lh:update:get", "lh:update:check", "lh:login-item:get",
	"lh:login-item:set", "lh:open-settings",
] as const;

/** A Tauri bridge is any non-Electron/non-test source using a Tauri runtime
 *  marker or explicitly assigning the `lh` window property. No file naming is
 *  assumed — T1/T2 may put it anywhere. */
const TAURI_MARKERS = /__TAURI_INTERNALS__|@tauri-apps\/api|#\[tauri::command\]|exposeInMainWorld\(\s*["']lh["']\s*,|\blh\s*:\s*\{/;
function tauriBridgeSources(): string[] {
	return walkFiles(root, /\.(ts|tsx|js|mjs|cjs|rs)$/).filter((file) => {
		const normalized = file.replaceAll("\\", "/");
		if (normalized.includes("/electron/") || normalized.includes("/tests/") || normalized.includes("/node_modules/")) return false;
		return TAURI_MARKERS.test(readFileSync(file, "utf8"));
	});
}
const tauriProjectExists = () => ["src-tauri/tauri.conf.json", "src-tauri/src/main.rs", "src-tauri/src/lib.rs"]
	.some((file) => existsSync(new URL(`../${file}`, import.meta.url)));

/** The renderer injection guard is owned by the two bridge files only. Rust
 *  sources legitimately carry a `#[tauri::command]` marker but cannot gate a
 *  renderer global, so they must not be subjected to a browser-guard check. */
function rendererBridgeSources(): string[] {
	return ["lib/tauri-bridge.ts", "components/tauri-bridge.ts"]
		.filter((file) => existsSync(new URL(`../${file}`, import.meta.url)))
		.map((file) => join(root, file));
}

describe("Electron window.lh contract (the shape Tauri must expose)", () => {
	const preload = read("electron/preload.cjs");
	const main = read("electron/main.cjs");
	const sidebar = read("components/sidebar.tsx");

	it("preload exposes exactly the 21 window.lh members, including both nested control bridges", () => {
		// Two dev-only keys live inside a conditional spread, one level deeper.
		const keys = [
			...objectLiteralKeys(preload, 'contextBridge.exposeInMainWorld("lh", {', 1),
			...objectLiteralKeys(preload, "\t...(process.argv?.includes(", 2),
		];
		assert.deepEqual(sorted(keys), sorted(BRIDGE_KEYS));
		assert.deepEqual(objectLiteralKeys(preload, "\tchatgpt: {", 2), sorted(CHATGPT_KEYS));
		assert.deepEqual(objectLiteralKeys(preload, "\tsubscriptions: {", 2), sorted(SUBSCRIPTION_KEYS));
	});

	it("the renderer's global Window type mirrors the preload bridge", () => {
		assert.deepEqual(objectLiteralKeys(sidebar, "lh?: {", 3), sorted(BRIDGE_KEYS));
	});

	it("preload and main agree on the same 20 lh: IPC channels", () => {
		assert.deepEqual(quotedChannels(preload), sorted(CHANNELS));
		for (const channel of CHANNELS) assert.match(main, new RegExp(`["']${channel}["']`), `main.cjs must handle ${channel}`);
	});

	it("every renderer window.lh member is part of the pinned contract", () => {
		const used = new Set<string>();
		for (const file of walkFiles(join(root, "components"), /\.(ts|tsx)$/)) {
			const source = readFileSync(file, "utf8");
			for (const match of source.matchAll(/window\.lh\??\.([A-Za-z_$][\w$]*)/g)) used.add(match[1]!);
			// The negative look-behind excludes localStorage keys such as
			// "lh.files.view" — those are strings, not bridge members.
			for (const match of source.matchAll(/(?<!["'`\w])lh\??\.([A-Za-z_$][\w$]*)/g)) used.add(match[1]!);
		}
		const allowed = new Set<string>(BRIDGE_KEYS);
		assert.deepEqual([...used].filter((key) => !allowed.has(key)), [], "renderer uses an undeclared bridge member");
		assert.ok(used.size > 0, "the audit must find renderer call sites");
	});
});

describe("Tauri implementation (skipped while T1/T2 source is absent)", () => {
	it("a Tauri project must ship a window.lh bridge source", (t) => {
		if (!tauriProjectExists()) return t.skip("GAP: no Tauri project files in this worktree (no src-tauri/ directory)");
		assert.ok(tauriBridgeSources().length > 0, "Tauri project exists but no window.lh bridge source was found");
	});

	it("the Tauri bridge exposes the full Electron window.lh key set", (t) => {
		const sources = tauriBridgeSources();
		if (sources.length === 0) return t.skip("GAP: Tauri bridge source not present yet — T1/T2 have not landed it");
		const text = sources.map((file) => readFileSync(file, "utf8")).join("\n");
		const missing = [...BRIDGE_KEYS].filter((key) => !bridgeKeyPattern(key).test(text));
		assert.deepEqual(missing, [], `Tauri bridge is missing window.lh members: ${missing.join(", ")}`);
		// Nested control bridges are typed by core contracts and delegated to
		// the single web transport; they are not re-spelled in the installer.
		assert.match(text, /ChatGPTControlBridge/, "chatgpt shape must come from the core contract");
		assert.match(text, /NativeSubscriptionControlBridge/, "subscriptions shape must come from the core contract");
	});

	it("the nested chatgpt/subscriptions contracts still match Electron", () => {
		const chatGPT = read("src/core/contracts/chatgpt.ts");
		const subscriptions = read("src/core/contracts/subscriptions.ts");
		for (const key of CHATGPT_KEYS) assert.match(chatGPT, new RegExp(`\\b${key}\\s*\\(`), `ChatGPTControlBridge.${key} missing`);
		for (const key of SUBSCRIPTION_KEYS) assert.match(subscriptions, new RegExp(`\\b${key}\\s*\\(`), `NativeSubscriptionControlBridge.${key} missing`);
	});

	it("the Tauri bridge injects window.lh only inside a Tauri runtime", (t) => {
		const sources = rendererBridgeSources();
		if (sources.length === 0) return t.skip("GAP: Tauri renderer bridge source not present yet — browser-mode guard unverifiable");
		for (const file of sources) {
			assert.match(readFileSync(file, "utf8"), /__TAURI_INTERNALS__|isTauri\(\)|__TAURI__/,
				`${file} must gate bridge injection on a real Tauri runtime`);
		}
	});

	it("Rust registers every lh_* command the renderer bridge invokes", (t) => {
		const lib = read("src-tauri/src/lib.rs");
		if (!/tauri::generate_handler|#\[tauri::command\]/.test(lib)) {
			return t.skip("GAP: src-tauri/src/lib.rs is still a stub — T1 native commands are pending");
		}
		const bridge = sourcesText();
		const commands = [...new Set([...bridge.matchAll(/"(lh_[a-z_]+)"/g)].map((match) => match[1]!))];
		assert.ok(commands.length > 0, "the bridge must declare lh_* commands");
		for (const command of commands) assert.match(lib, new RegExp(`\\b${command}\\b`), `Rust command ${command} missing`);
	});

	it("Rust emits its lh:* events in canonical colon form", (t) => {
		const rustDir = join(root, "src-tauri/src");
		if (!existsSync(rustDir)) return t.skip("GAP: no Rust sources in this worktree");
		const text = walkFiles(rustDir, /\.rs$/).map((file) => readFileSync(file, "utf8")).join("\n");
		if (!/tauri::generate_handler|#\[tauri::command\]/.test(text)) {
			return t.skip("GAP: src-tauri/src is still a stub — T1 native event emission is pending");
		}
		// Only four events originate in Rust. `lh:chatgpt:changed` and
		// `lh:subscriptions:changed` are Electron main-process pushes; the Tauri
		// port's web transports never emit them (tracked as a parity gap).
		for (const event of ["lh:zoom", "lh:power-state", "lh:update-status", "lh:open-settings"]) {
			assert.match(text, new RegExp(`emit\\(\\s*["']${event}["']`), `Rust emit ${event} missing`);
		}
		assert.doesNotMatch(text, /emit\(\s*["']lh-(?:zoom|power-state|update-status|open-settings)["']/,
			"Rust must not fall back to hyphenated event names");
	});
});

function sourcesText() {
	return tauriBridgeSources().map((file) => readFileSync(file, "utf8")).join("\n");
}
