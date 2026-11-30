/** Focused coverage for the one module-level subscription change hub shared
 *  by the Tauri web transports, the bridge's native change listeners and the
 *  sidebar's SSE→onChange forwarding. No React, no real Tauri IPC. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWebChatGPTBridge, createWebNativeBridge } from "../components/settings/subscription-client.ts";
import {
	createLhBridge,
	createTauriListen,
	createTauriNotifyHub,
	emitSubscriptionChange,
	type LhWindowLike,
	type TauriInternalsLike,
	type TauriInvoke,
} from "../lib/tauri-bridge.ts";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture() {
	const handlers = new Map<number | string, (event: unknown) => void>();
	const byEvent = new Map<string, number | string>();
	let next = 1;
	const internals: TauriInternalsLike = {
		invoke: (async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
			if (cmd === "plugin:event|listen") {
				const id = next++;
				byEvent.set(String(args?.event), args?.handler as number | string);
				return id as T;
			}
			return undefined as T;
		}) as TauriInvoke,
		transformCallback: (cb) => {
			const id = next++;
			handlers.set(id, cb);
			return id;
		},
	};
	const emit = (event: string, payload: unknown) => {
		const id = byEvent.get(event);
		const handler = id === undefined ? undefined : handlers.get(id);
		handler?.({ event, id, payload });
	};
	return { internals, win: { __TAURI_INTERNALS__: internals } as LhWindowLike, emit };
}

describe("Tauri subscription change hub", () => {
	it("fans one change out to every subscriber, including resync, and detaches", () => {
		const seen: string[] = [];
		const hub = createTauriNotifyHub();
		const offEvent = hub.subscribe("subscriptions-changed", () => seen.push("event"));
		const offResync = hub.onResync(() => seen.push("resync"));
		const offOther = hub.subscribe("chats-changed", () => seen.push("other"));

		emitSubscriptionChange();
		hub.dispatch("subscriptions-changed", "{}");
		hub.fireOpen();
		hub.dispatch("chats-changed", "{}");
		hub.fireOpen();
		assert.deepEqual(seen, Array(4).fill(["event", "resync"]).flat());

		offEvent(); offResync(); offOther();
		emitSubscriptionChange();
		hub.fireOpen();
		assert.equal(seen.length, 8);
	});

	it("reaches web transport onChange from both the shared emitter and native events", async () => {
		const f = fixture();
		const hub = createTauriNotifyHub();
		const bridge = createLhBridge({
			invoke: f.internals.invoke!,
			listen: createTauriListen(f.internals),
			platform: "darwin",
			chatgpt: createWebChatGPTBridge(hub),
			subscriptions: createWebNativeBridge(hub),
			openSubscriptionBrowser: async () => {},
		});
		const chat: number[] = [];
		const sub: number[] = [];
		const offChat = bridge.chatgpt!.onChange(() => chat.push(1));
		const offSub = bridge.subscriptions!.onChange(() => sub.push(1));
		await flush(); // let the async event-plugin registrations settle

		emitSubscriptionChange(); // the SSE frame forwarded by SidebarProvider
		assert.deepEqual(chat, [1]);
		assert.deepEqual(sub, [1]);
		f.emit("lh:chatgpt:changed", undefined);
		assert.deepEqual(chat, [1, 1]);
		assert.deepEqual(sub, [1, 1], "one native push reaches every shared subscriber once");

		offChat(); offSub();
		emitSubscriptionChange();
		f.emit("lh:subscriptions:changed", undefined);
		assert.deepEqual(chat, [1, 1]);
		assert.deepEqual(sub, [1, 1]);
	});

	it("bootstrap installs both web transports with the shared hub, not null", async () => {
		const f = fixture();
		const win = {
			...f.win,
			location: { origin: "http://localhost:1" },
			fetch: (async () => new Response()) as typeof globalThis.fetch,
		} as LhWindowLike;
		const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
		Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: win });
		try {
			await import("../components/tauri-bridge.ts");
			assert.ok(win.lh, "the bridge is installed in a Tauri window");
			const seen: number[] = [];
			const off = win.lh.chatgpt!.onChange(() => seen.push(1));
			emitSubscriptionChange();
			assert.deepEqual(seen, [1], "the pre-React web transport is subscribed to the hub");
			off();
		} finally {
			if (previous) Object.defineProperty(globalThis, "window", previous);
			else Reflect.deleteProperty(globalThis, "window");
		}
	});
});
