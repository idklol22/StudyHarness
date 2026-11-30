import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import {
	LH_COMMANDS,
	LH_EVENTS,
	createLhBridge,
	createTauriListen,
	detectPlatform,
	eventAliases,
	filePathFor,
	installTauriBridge,
	installDesktopApiFetch,
	installDesktopApiEventSource,
	isTauriWindow,
	resolveBrowserAction,
	type LhWindowLike,
	type TauriInternalsLike,
	type TauriInvoke,
} from "../lib/tauri-bridge.ts";

/** Let the async `listen` IPC promises settle before asserting. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Call { cmd: string; args?: Record<string, unknown> }

/** A minimal Tauri webview: real `invoke`/`transformCallback` plumbing, fake
 *  event plugin, no DOM and no npm Tauri package. */
function fixture() {
	const calls: Call[] = [];
	const replies = new Map<string, unknown>();
	const handlers = new Map<number | string, (event: unknown) => void>();
	const byEvent = new Map<string, number | string>();
	const unregistered: Array<[string, unknown]> = [];
	let next = 1;
	const invoke = async <T = unknown,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
		calls.push({ cmd, args });
		if (cmd === "plugin:event|listen") {
			const id = next++;
			byEvent.set(String(args?.event), args?.handler as number | string);
			return id as T;
		}
		if (cmd === "plugin:event|unlisten") {
			unregistered.push([String(args?.event), args?.eventId]);
			return undefined as T;
		}
		return (replies.has(cmd) ? replies.get(cmd) : undefined) as T;
	};
	const internals: TauriInternalsLike = {
		invoke,
		transformCallback: (cb) => {
			const id = next++;
			handlers.set(id, cb);
			return id;
		},
	};
	const win: LhWindowLike = {
		__TAURI_INTERNALS__: internals,
		__TAURI_EVENT_PLUGIN_INTERNALS__: {
			unregisterListener: (event, id) => { unregistered.push([event, id]); },
		},
		navigator: { platform: "Win32" },
		document: { documentElement: { dataset: {} } },
	};
	const emit = (event: string, payload: unknown) => {
		const handlerId = byEvent.get(event);
		const handler = handlerId === undefined ? undefined : handlers.get(handlerId);
		handler?.({ event, id: handlerId, payload });
	};
	return { calls, replies, internals, win, emit, unregistered };
}

function webDeps() {
	const chatCalls: string[] = [];
	const subCalls: string[] = [];
	const chatgpt = {
		status: async () => { chatCalls.push("chatgpt.status"); return "chat-status"; },
		login: async (id?: string) => { chatCalls.push(`chatgpt.login:${id ?? ""}`); return "chat-status"; },
		onChange: () => () => {},
	} as unknown as ChatGPTControlBridge;
	const subscriptions = {
		status: async () => { subCalls.push("subscriptions.status"); return []; },
		login: async (id: string) => { subCalls.push(`subscriptions.login:${id}`); },
		onChange: () => () => {},
	} as unknown as NativeSubscriptionControlBridge;
	return { chatgpt, subscriptions, chatCalls, subCalls };
}

describe("Tauri detection and browser absence", () => {
	it("installs only when __TAURI_INTERNALS__.invoke exists, and never in a browser", () => {
		const browser: LhWindowLike = { navigator: { platform: "Win32" } };
		assert.equal(isTauriWindow(browser), false);
		assert.equal(installTauriBridge(browser, webDeps()), false);
		assert.equal(browser.lh, undefined, "browser builds have no window.lh");

		const half: LhWindowLike = { __TAURI_INTERNALS__: {} };
		assert.equal(isTauriWindow(half), false);
		assert.equal(installTauriBridge(half, webDeps()), false);
		assert.equal(half.lh, undefined);

		const tauri = fixture().win;
		assert.equal(isTauriWindow(tauri), true);
	});

	it("never clobbers an existing bridge", () => {
		const f = fixture();
		const existing = { platform: "darwin" } as NonNullable<LhWindowLike["lh"]>;
		f.win.lh = existing;
		assert.equal(installTauriBridge(f.win, webDeps()), false);
		assert.equal(f.win.lh, existing);
		assert.deepEqual(f.calls, []);
	});

	it("derives Electron-style platform strings without IPC", () => {
		assert.equal(detectPlatform({ platform: "MacIntel" }), "darwin");
		assert.equal(detectPlatform({ userAgentData: { platform: "macOS" } }), "darwin");
		assert.equal(detectPlatform({ platform: "Win32" }), "win32");
		assert.equal(detectPlatform({ platform: "Linux x86_64" }), "linux");
		assert.equal(detectPlatform({ platform: "iPhone" }), "ios");
		assert.equal(detectPlatform(undefined), "");
	});
});

describe("Tauri command + event contract", () => {
	it("uses the lh_<command> names from the Rust side", () => {
		assert.deepEqual({ ...LH_COMMANDS }, {
			platform: "lh_platform",
			expandWindow: "lh_expand_window",
			getZoom: "lh_get_zoom",
			chooseAttachmentFolder: "lh_choose_attachment_folder",
			captureScreen: "lh_capture_screen",
			setAppearance: "lh_set_appearance",
			getPowerState: "lh_power_state",
			getUpdateState: "lh_get_update_state",
			checkForUpdates: "lh_check_for_updates",
			installUpdate: "lh_install_update",
			getOpenAtLogin: "lh_get_open_at_login",
			setOpenAtLogin: "lh_set_open_at_login",
			takeOpenSettings: "lh_take_open_settings",
			openSubscriptionBrowser: "lh_open_subscription_browser",
		});
	});

	it("uses the Electron-compatible event names", () => {
		assert.deepEqual(eventAliases("lh:zoom"), ["lh:zoom", "lh-zoom"]);
		assert.deepEqual(eventAliases("lh-zoom"), ["lh-zoom"]);
		assert.deepEqual({ ...LH_EVENTS }, {
			zoom: "lh:zoom",
			powerState: "lh:power-state",
			updateStatus: "lh:update-status",
			openSettings: "lh:open-settings",
			chatgptChanged: "lh:chatgpt:changed",
			subscriptionsChanged: "lh:subscriptions:changed",
		});
	});

	it("installs the full window.lh shape components read", () => {
		const f = fixture();
		assert.equal(installTauriBridge(f.win, webDeps()), true);
		assert.deepEqual(Object.keys(f.win.lh!).sort(), [
			"captureScreen", "chatgpt", "checkForUpdates", "chooseAttachmentFolder", "expandWindow",
			"getOpenAtLogin", "getPathForFile", "getPowerState", "getUpdateState", "getZoom",
			"installUpdate", "onOpenSettings", "onPowerState", "onUpdateStatus", "onZoom",
			"openSubscriptionBrowser", "platform", "setAppearance", "setOpenAtLogin",
			"subscriptionTransport", "subscriptions",
		]);
		assert.equal(f.win.lh!.subscriptionTransport, "web");
		assert.equal(f.win.lh!.platform, "win32");
	});
});

describe("pure bridge mapping", () => {
	function bridgeFixture() {
		const f = fixture();
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals, f.win.__TAURI_EVENT_PLUGIN_INTERNALS__),
			platform: "darwin",
			...webDeps(),
		});
		return { ...f, bridge };
	}

	it("maps value-returning methods to their commands and payloads", async () => {
		const f = bridgeFixture();
		f.replies.set("lh_get_zoom", 1.5);
		f.replies.set("lh_choose_attachment_folder", "/docs");
		f.replies.set("lh_capture_screen", "data:image/png;base64,AA");
		f.replies.set("lh_power_state", "battery");
		f.replies.set("lh_get_update_state", { status: "downloaded", version: "1.2.3", revision: 2 });
		f.replies.set("lh_get_open_at_login", true);
		f.replies.set("lh_set_open_at_login", false);

		assert.equal(await f.bridge.getZoom!(), 1.5);
		assert.equal(await f.bridge.chooseAttachmentFolder!(), "/docs");
		assert.equal(await f.bridge.captureScreen!(), "data:image/png;base64,AA");
		assert.equal(await f.bridge.getPowerState!(), "battery");
		assert.deepEqual(await f.bridge.getUpdateState!(), { status: "downloaded", version: "1.2.3", revision: 2 });
		assert.equal(await f.bridge.getOpenAtLogin!(), true);
		assert.equal(await f.bridge.setOpenAtLogin!(true), false);

		assert.deepEqual(f.calls.filter((c) => c.cmd.startsWith("lh_")).map((c) => c.cmd), [
			"lh_take_open_settings", "lh_get_zoom", "lh_choose_attachment_folder", "lh_capture_screen",
			"lh_power_state", "lh_get_update_state", "lh_get_open_at_login",
			"lh_set_open_at_login",
		]);
		assert.deepEqual(f.calls.filter((c) => c.cmd.startsWith("lh_")).at(-1)?.args, { enabled: true });
	});

	it("maps fire-and-forget methods without throwing when Rust is absent", async () => {
		const f = bridgeFixture();
		f.bridge.expandWindow();
		f.bridge.setAppearance!({ mode: "light", background: "#eee" });
		f.bridge.installUpdate!();
		await f.bridge.checkForUpdates!();
		await flush();
		const commands = f.calls.filter((c) => c.cmd.startsWith("lh_"));
		assert.deepEqual(commands.map((c) => c.cmd), [
			"lh_take_open_settings", "lh_expand_window", "lh_set_appearance",
			"lh_install_update", "lh_check_for_updates",
		]);
		assert.deepEqual(commands[2]?.args, { appearance: { mode: "light", background: "#eee" } });
		assert.deepEqual(commands[1]?.args, undefined);
	});

	it("unwraps Tauri event payloads for zoom, power and update subscribers", async () => {
		const f = bridgeFixture();
		const zoom: number[] = [];
		const power: string[] = [];
		const updates: unknown[] = [];
		const offZoom = f.bridge.onZoom!((n) => zoom.push(n));
		const offPower = f.bridge.onPowerState!((s) => power.push(s));
		const offUpdates = f.bridge.onUpdateStatus!((s) => updates.push(s));
		await flush();

		f.emit("lh:zoom", 1.25);
		f.emit("lh:power-state", "battery");
		f.emit("lh:update-status", { status: "idle", version: null, revision: 0 });
		assert.deepEqual(zoom, [1.25]);
		assert.deepEqual(power, ["battery"]);
		assert.deepEqual(updates, [{ status: "idle", version: null, revision: 0 }]);

		// The Rust shell emits hyphenated names; both spellings are accepted.
		f.emit("lh-zoom", 2);
		f.emit("lh-power-state", "power");
		assert.deepEqual(zoom, [1.25, 2]);
		assert.deepEqual(power, ["battery", "power"]);

		offZoom(); offPower(); offUpdates();
		await flush();
		assert.deepEqual(
			[...new Set(f.calls.filter((c) => c.cmd === "plugin:event|unlisten").map((c) => String(c.args?.event)))].sort(),
			["lh-power-state", "lh-update-status", "lh-zoom", "lh:power-state", "lh:update-status", "lh:zoom"].sort(),
		);
	});

	it("buffers lh:open-settings until React subscribes, like the preload", async () => {
		const f = bridgeFixture();
		await flush();
		f.emit("lh-open-settings", "general");
		const seen: string[] = [];
		const off = f.bridge.onOpenSettings!((section) => seen.push(section));
		assert.deepEqual(seen, ["general"]);
		f.emit("lh:open-settings", "keys");
		assert.deepEqual(seen, ["general", "keys"]);
		off();
		f.emit("lh:open-settings", "plugins");
		assert.deepEqual(seen, ["general", "keys"], "old cleanup cannot remove a newer subscriber");
	});

	it("flushes a menu/deep-link request buffered in Rust before the webview listened", async () => {
		const f = fixture();
		f.replies.set("lh_take_open_settings", "keys");
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals),
			platform: "darwin",
			...webDeps(),
		});
		await flush();
		const seen: string[] = [];
		bridge.onOpenSettings!((section) => seen.push(section));
		assert.deepEqual(seen, ["keys"], "the snapshot reaches the first React subscriber");
		assert.ok(f.calls.some((c) => c.cmd === "lh_take_open_settings"));
	});

	it("does not replay a buffered section already delivered as a live push", async () => {
		const f = fixture();
		const invoke = f.internals.invoke!;
		f.internals.invoke = async (cmd, args) => {
			if (cmd === "lh_take_open_settings") await flush(); // let the event land first
			return invoke(cmd, args);
		};
		f.replies.set("lh_take_open_settings", "general");
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals),
			platform: "darwin",
			...webDeps(),
		});
		await flush();
		f.emit("lh:open-settings", "general");
		await flush();
		const seen: string[] = [];
		bridge.onOpenSettings!((section) => seen.push(section));
		assert.deepEqual(seen, ["general"]);
	});

	it("does not let a stale Rust snapshot override a newer live push", async () => {
		const f = fixture();
		const invoke = f.internals.invoke!;
		f.internals.invoke = async (cmd, args) => {
			if (cmd === "lh_take_open_settings") await flush(); // land the live push first
			return invoke(cmd, args);
		};
		f.replies.set("lh_take_open_settings", "general");
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals),
			platform: "darwin",
			...webDeps(),
		});
		// The menu fires a second, newer navigation while the snapshot is in flight.
		f.emit("lh:open-settings", "keys");
		await flush();
		const seen: string[] = [];
		bridge.onOpenSettings!((section) => seen.push(section));
		assert.deepEqual(seen, ["keys"], "a newer live push wins over the stale snapshot");
	});

	it("delegates chatgpt/subscriptions to the injected web transports", async () => {
		const deps = webDeps();
		const f = fixture();
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals),
			platform: "darwin",
			...deps,
		});
		assert.equal(await bridge.chatgpt!.status(), "chat-status");
		await bridge.chatgpt!.login!("acct-1");
		await bridge.subscriptions!.status();
		assert.deepEqual(deps.chatCalls, ["chatgpt.status", "chatgpt.login:acct-1"]);
		assert.deepEqual(deps.subCalls, ["subscriptions.status"]);
	});

	it("returns only real native paths and never guesses from a file name", () => {
		assert.equal(filePathFor({ path: "/notes/a.pdf" } as unknown as File), "/notes/a.pdf");
		assert.throws(() => filePathFor({ name: "/not/a/path.pdf" } as unknown as File), /No native file path/);
		assert.throws(() => filePathFor({ path: "" } as unknown as File), /No native file path/);
	});
});

describe("desktop API header injection", () => {
	const ORIGIN = "http://127.0.0.1:43123";
	const HEADER = "x-learnharness-desktop";

	function fetchFixture() {
		const seen: Array<{ input: RequestInfo | URL; init?: RequestInit; receiver: unknown }> = [];
		const replies = new Map<string, Record<string, string>>();
		const calls: Call[] = [];
		const originalFetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
			seen.push({ input, init, receiver: this });
			return { ok: true } as Response;
		} as typeof globalThis.fetch;
		const invoke: TauriInvoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
			calls.push({ cmd, args });
			return (replies.get(String(args?.url)) ?? {}) as T;
		};
		const win: LhWindowLike = { fetch: originalFetch, location: { origin: ORIGIN } };
		return { win, seen, replies, calls, invoke, originalFetch };
	}

	it("injects the Rust header into relative /api fetches without wrapping twice", async () => {
		const f = fetchFixture();
		f.replies.set(`${ORIGIN}/api/chats`, { [HEADER]: "secret-123" });
		assert.equal(installDesktopApiFetch(f.win, f.invoke), true);
		const wrapped = f.win.fetch;
		assert.notEqual(wrapped, f.originalFetch);
		assert.equal(installDesktopApiFetch(f.win, f.invoke), false);
		assert.equal(f.win.fetch, wrapped, "installation is idempotent per window");

		await f.win.fetch!("/api/chats", { method: "POST", headers: { "x-test": "1" } });
		assert.deepEqual(f.calls, [{ cmd: "lh_desktop_api_headers", args: { url: `${ORIGIN}/api/chats` } }]);
		assert.equal(f.seen.length, 1, "the captured original fetch is called once — no recursion");
		assert.equal(f.seen[0]!.input, "/api/chats", "the original RequestInfo is passed through");
		assert.equal(f.seen[0]!.init?.method, "POST");
		const headers = new Headers(f.seen[0]!.init?.headers);
		assert.equal(headers.get("x-test"), "1");
		assert.equal(headers.get(HEADER), "secret-123");
	});

	it("preserves Request and init headers, with Rust's header winning", async () => {
		const f = fetchFixture();
		f.replies.set(`${ORIGIN}/api/graph`, { [HEADER]: "from-rust" });
		installDesktopApiFetch(f.win, f.invoke);
		const request = new Request(`${ORIGIN}/api/graph`, {
			headers: { "x-app": "app", [HEADER]: "spoofed" },
		});
		await f.win.fetch!(request, { headers: { "x-init": "init" } });
		const headers = new Headers(f.seen[0]!.init?.headers);
		assert.equal(headers.get("x-app"), "app");
		assert.equal(headers.get("x-init"), "init");
		assert.equal(headers.get(HEADER), "from-rust");
		assert.equal(f.seen[0]!.input, request, "the Request itself is reused, not cloned");
	});

	it("passes requests through unchanged when Rust grants no header", async () => {
		const f = fetchFixture();
		installDesktopApiFetch(f.win, f.invoke);
		const init: RequestInit = { method: "GET", headers: { "x-only": "mine" } };
		await f.win.fetch!("https://other.example/api/secret", init);
		assert.equal(f.seen[0]!.init, init, "no new Headers object when there is nothing to inject");
		assert.equal(f.seen.length, 1);
	});

	it("still sends when the desktop API command is unavailable", async () => {
		const f = fetchFixture();
		installDesktopApiFetch(f.win, async () => { throw new Error("command missing"); });
		await f.win.fetch!("/api/chats");
		assert.equal(f.seen.length, 1, "IPC failure never breaks application traffic");
	});

	it("does not wrap fetch when the installer runs outside Tauri", () => {
		const { originalFetch } = fetchFixture();
		const browser: LhWindowLike = { fetch: originalFetch, navigator: { platform: "Win32" } };
		assert.equal(installTauriBridge(browser, webDeps()), false);
		assert.equal(browser.fetch, originalFetch, "browser builds keep their original fetch");
	});

	it("injects into XMLHttpRequest via open/setRequestHeader/send", async () => {
		const calls: Call[] = [];
		const invoke: TauriInvoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
			calls.push({ cmd, args });
			return { [HEADER]: "secret-123" } as T;
		};
		class FakeXhr {
			events: string[] = [];
			open() { this.events.push("open"); }
			setRequestHeader(name: string, value: string) { this.events.push(`header:${name}:${value}`); }
			send(body?: unknown) { this.events.push(`send:${String(body)}`); }
		}
		const win: LhWindowLike = {
			fetch: (async () => ({ ok: true }) as Response) as typeof globalThis.fetch,
			location: { origin: ORIGIN },
			XMLHttpRequest: FakeXhr as unknown as typeof globalThis.XMLHttpRequest,
		};
		assert.equal(installDesktopApiFetch(win, invoke), true);
		const xhr = new FakeXhr() as unknown as XMLHttpRequest;
		xhr.open("GET", "/api/graph");
		xhr.send(null);
		const callerSet = new FakeXhr() as unknown as XMLHttpRequest;
		callerSet.open("GET", "/api/graph");
		callerSet.setRequestHeader(HEADER, "caller-value");
		callerSet.send(null);
		await flush();
		await flush();

		assert.deepEqual(calls, [
			{ cmd: "lh_desktop_api_headers", args: { url: `${ORIGIN}/api/graph` } },
			{ cmd: "lh_desktop_api_headers", args: { url: `${ORIGIN}/api/graph` } },
		]);
		assert.deepEqual((xhr as unknown as FakeXhr).events, [
			"open", `header:${HEADER}:secret-123`, "send:null",
		], "the header is committed before send");
		assert.deepEqual((callerSet as unknown as FakeXhr).events, [
			"open", `header:${HEADER}:caller-value`, "send:null",
		], "a caller-set capability header is never duplicated");
	});

	it("gives the SSE channel the capability header (EventSource cannot set headers)", async () => {
		const calls: Call[] = [];
		const seen: Array<{ url: string; header: string | null }> = [];
		const originalFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			seen.push({
				url: String(input),
				header: new Headers(init?.headers).get(HEADER),
			});
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('event: ready\ndata: {"ok":true}\n\n'));
					controller.close();
				},
			});
			return new Response(body, { status: 200 });
		}) as typeof globalThis.fetch;
		const invoke: TauriInvoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
			calls.push({ cmd, args });
			if (cmd === "lh_desktop_api_headers" && args?.url === `${ORIGIN}/api/events`) {
				return { [HEADER]: "sse-secret" } as T;
			}
			return {} as T;
		};
		const win: LhWindowLike = {
			fetch: originalFetch,
			location: { origin: ORIGIN },
			EventSource: class OriginalEventSource {} as unknown as typeof globalThis.EventSource,
		};
		assert.equal(installDesktopApiFetch(win, invoke), true);
		assert.equal(installDesktopApiEventSource(win), true);
		assert.equal(installDesktopApiEventSource(win), false, "idempotent per window");

		const source = new win.EventSource!("/api/events") as EventSource;
		const frames: string[] = [];
		source.addEventListener("ready", (event) => { frames.push((event as MessageEvent).data); });
		await flush();
		await flush();

		assert.deepEqual(frames, ['{"ok":true}'], "named SSE frames reach the renderer");
		assert.ok(calls.some((c) => c.cmd === "lh_desktop_api_headers" && c.args?.url === `${ORIGIN}/api/events`));
		assert.deepEqual(seen, [{ url: `${ORIGIN}/api/events`, header: "sse-secret" }]);
		source.close();
		await flush();
	});
});

describe("Tauri listen + platform refinement", () => {
	it("registers and unsubscribes through the event plugin IPC", async () => {
		const f = fixture();
		const listen = createTauriListen(f.internals, f.win.__TAURI_EVENT_PLUGIN_INTERNALS__);
		const seen: number[] = [];
		const off = await listen<number>("lh:zoom", (n) => seen.push(n));
		const register = f.calls.find((c) => c.cmd === "plugin:event|listen");
		assert.ok(register);
		assert.equal(register.args?.event, "lh:zoom");
		assert.deepEqual(register.args?.target, { kind: "Any" });
		assert.equal(typeof register.args?.handler, "number");
		f.emit("lh:zoom", 2);
		assert.deepEqual(seen, [2]);
		off();
		await flush();
		assert.ok(f.calls.some((c) => c.cmd === "plugin:event|unlisten"));
		assert.ok(f.unregistered.length >= 1);
	});

	it("refines the navigator platform from lh_platform when Rust supplies it", async () => {
		const f = fixture();
		f.replies.set("lh_platform", "darwin");
		assert.equal(installTauriBridge(f.win, webDeps()), true);
		assert.equal(f.win.lh!.platform, "win32", "synchronous fallback is available at once");
		await flush();
		assert.equal(f.win.lh!.platform, "darwin");
		assert.equal(f.win.document!.documentElement!.dataset!.lhPlatform, "darwin");
		assert.deepEqual(f.calls.find((c) => c.cmd === "lh_platform"), { cmd: "lh_platform", args: undefined });
	});

	it("accepts only server-issued, same-origin sign-in actions", () => {
		assert.equal(
			resolveBrowserAction("/api/subscriptions/browser?id=6cbfe1e4-cfd5-4a4b-9a6d-1234567890ab", "http://localhost:3000"),
			"http://localhost:3000/api/subscriptions/browser?id=6cbfe1e4-cfd5-4a4b-9a6d-1234567890ab",
		);
		assert.equal(resolveBrowserAction("https://evil.example/steal", "http://localhost:3000"), null);
		assert.equal(resolveBrowserAction("/api/subscriptions/browser?id=nope", "http://localhost:3000"), null);
	});
});
