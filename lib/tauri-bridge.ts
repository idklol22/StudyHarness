/**
 * Tauri renderer bridge — pure mapping + installer helpers.
 *
 * Tauri v2 injects `window.__TAURI_INTERNALS__` into every webview before any
 * page script runs (crates/tauri/scripts/core.js): `invoke`,
 * `transformCallback`, `unregisterCallback`. These are the very primitives
 * `@tauri-apps/api` wraps, so the bridge needs NO npm Tauri dependency: the
 * browser bundle stays free of a Tauri runtime and this module can be tested
 * with plain objects (no DOM, no webview).
 *
 * Event listeners use the event plugin's own IPC, exactly like
 * `@tauri-apps/api/event#listen`:
 *   invoke('plugin:event|listen', { event, target, handler })
 *   invoke('plugin:event|unlisten', { event, eventId })
 * The handler receives `{ event, id, payload }`; we hand only `payload` to
 * the app's callbacks, matching Electron's preload (`ipcRenderer.on`).
 *
 * Everything here is side-effect free except `installTauriBridge`, which
 * installs `window.lh` ONLY when the Tauri global is present. It also wraps
 * `fetch`/`XMLHttpRequest` at that point so same-origin `/api` requests carry
 * the server's random desktop capability header. Browser builds never get a
 * bridge and never get a wrapped network API.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge, PowerState, ServerEventType, ServerEvents, ThemeMode } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";

export type TauriInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type TauriEventCallback<T = unknown> = (payload: T) => void;
export type TauriListen = <T = unknown>(event: string, cb: TauriEventCallback<T>) => Promise<() => void>;

export interface TauriInternalsLike {
	invoke?: TauriInvoke;
	transformCallback?: (callback: (event: unknown) => void, once?: boolean) => number | string;
	unregisterCallback?: (id: number | string) => void;
}

declare global {
	interface Window {
		/** Tauri v2's IPC bootstrap. Absent in a plain browser and in Electron. */
		__TAURI_INTERNALS__?: TauriInternalsLike;
		/** Installed by the Tauri event plugin's init script. */
		__TAURI_EVENT_PLUGIN_INTERNALS__?: {
			unregisterListener?: (event: string, id: number) => void;
		};
	}
}

/** The window surface the installer needs; a plain object works in tests.
 *  `lh`'s shape comes from the single declaration in components/sidebar.tsx —
 *  this module never redeclares it (that would be a conflicting declaration). */
export interface LhWindowLike {
	__TAURI_INTERNALS__?: TauriInternalsLike;
	__TAURI_EVENT_PLUGIN_INTERNALS__?: Window["__TAURI_EVENT_PLUGIN_INTERNALS__"];
	lh?: Window["lh"];
	document?: { documentElement?: { dataset?: Record<string, string | undefined> } };
	navigator?: {
		userAgent?: string;
		platform?: string;
		userAgentData?: { platform?: string };
	};
	location?: { origin?: string };
	fetch?: typeof globalThis.fetch;
	XMLHttpRequest?: typeof globalThis.XMLHttpRequest;
	EventSource?: typeof globalThis.EventSource;
}

export type LhBridge = NonNullable<Window["lh"]>;

/**
 * The Rust command contract (agent T1, branch tauri-port). Every name follows
 * the `lh_<command>` convention; keep this table in sync with src-tauri.
 * Argument names mirror the Rust signatures exactly:
 *   lh_set_appearance(appearance: { mode, background })
 *   lh_set_open_at_login(enabled: boolean)
 *   lh_open_subscription_browser(action: string)
 */
export const LH_COMMANDS = Object.freeze({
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
} as const);

/** Internal transport command, not a `window.lh` member. Rust returns the
 *  desktop capability header only for same-origin `/api` URLs. */
const DESKTOP_API_HEADERS_COMMAND = "lh_desktop_api_headers";

/** Event names mirror Electron's preload channels. Tauri allows letters,
 *  digits, `-`, `/`, `:` and `_` in event names, so these are valid as-is.
 *  `eventAliases()` also listens to the hyphen spelling used by the Rust
 *  shell, so either emit convention reaches the same callback. */
export const LH_EVENTS = Object.freeze({
	zoom: "lh:zoom",
	powerState: "lh:power-state",
	updateStatus: "lh:update-status",
	openSettings: "lh:open-settings",
	chatgptChanged: "lh:chatgpt:changed",
	subscriptionsChanged: "lh:subscriptions:changed",
} as const);

/**
 * The Electron bridge uses `lh:zoom` while the Rust shell emits e.g.
 * `lh-power-state`; Tauri accepts both spellings. Listening to both makes the
 * front end independent of which convention the Rust side settled on.
 */
export function eventAliases(event: string): string[] {
	const hyphen = event.replace(/:/g, "-");
	return hyphen === event ? [event] : [event, hyphen];
}

/** One module-level change fan-out for the Tauri renderer. The web transports
 *  are installed before React mounts, so they cannot take a React notify hub;
 *  they subscribe here instead, as do the bridge's native change listeners.
 *  No payload crosses this hub — `onChange` consumers re-fetch truth. */
type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

export function subscribeSubscriptionChange(listener: ChangeListener): () => boolean {
	changeListeners.add(listener);
	return () => changeListeners.delete(listener);
}

export function emitSubscriptionChange(): void {
	for (const listener of [...changeListeners]) {
		try { listener(); } catch (error) { console.error("[lh] subscription change listener failed:", error); }
	}
}

/** The notify-hub shape the web transports expect, backed by the fan-out
 *  above. They subscribe the same listener to `subscriptions-changed` and to
 *  resync; the Set de-duplicates it. Other event names are inert here. */
export function createTauriNotifyHub() {
	return {
		subscribe<K extends ServerEventType>(type: K, cb: (payload: ServerEvents[K]) => void): () => boolean {
			if (type !== "subscriptions-changed") return () => false;
			return subscribeSubscriptionChange(cb as unknown as ChangeListener);
		},
		onResync(cb: () => void) { return subscribeSubscriptionChange(cb); },
		dispatch(name: string, _raw: string) {
			if (name === "subscriptions-changed") emitSubscriptionChange();
		},
		fireOpen() { emitSubscriptionChange(); },
	};
}

/** Tauri is identified by its IPC bootstrap, never by a user-agent guess. */
export function isTauriWindow(win: LhWindowLike | null | undefined): boolean {
	return typeof win?.__TAURI_INTERNALS__ === "object"
		&& typeof win.__TAURI_INTERNALS__?.invoke === "function";
}

/**
 * `window.lh.platform` is read synchronously during React mount, while IPC is
 * async: derive the Node-style value Electron uses from webview navigator
 * data, then let the installer refine it from `lh_platform` when available.
 * Pure — exported for tests.
 */
export function detectPlatform(nav?: LhWindowLike["navigator"]): string {
	const raw = nav?.userAgentData?.platform || nav?.platform || "";
	if (/mac/i.test(raw)) return "darwin";
	if (/win/i.test(raw)) return "win32";
	if (/linux/i.test(raw)) return "linux";
	if (/android/i.test(raw)) return "android";
	if (/iphone|ipad|ios/i.test(raw)) return "ios";
	return "";
}

/**
 * Build a Tauri `listen` from the injected webview globals. The event plugin
 * delivers `{ event, id, payload }`; callers get just the payload, which is
 * what every existing `window.lh?.on*` consumer expects.
 */
export function createTauriListen(
	internals: TauriInternalsLike,
	eventInternals?: Window["__TAURI_EVENT_PLUGIN_INTERNALS__"],
): TauriListen {
	return <T>(event: string, cb: TauriEventCallback<T>): Promise<() => void> => {
		const invoke = internals.invoke;
		const transform = internals.transformCallback;
		// A webview without the primitives behaves like a browser: no events.
		if (!invoke || !transform) return Promise.resolve(() => {});
		return invoke<number>("plugin:event|listen", {
			event,
			target: { kind: "Any" },
			handler: transform((raw: unknown) => {
				const payload = raw !== null && typeof raw === "object" && "payload" in raw
					? (raw as { payload: T }).payload
					: raw as T;
				cb(payload);
			}),
		}).then((eventId) => () => {
			try { eventInternals?.unregisterListener?.(event, eventId); } catch { /* best effort */ }
			void invoke("plugin:event|unlisten", { event, eventId }).catch(() => {});
		});
	};
}

export type DesktopApiHeaders = Readonly<Record<string, string>>;

function isRequestLike(input: RequestInfo | URL): input is Request {
	return typeof input !== "string" && "url" in input && "headers" in input;
}

/**
 * Rust parses the URL with `tauri::Url`, so relative `/api/...` paths (used by
 * nearly every renderer call site) must be resolved against the app origin
 * before the IPC call. An unparsable URL stays unparsable and gets no secret.
 */
function desktopApiUrl(input: RequestInfo | URL, win: LhWindowLike): string {
	const raw = typeof input === "string" ? input : isRequestLike(input) ? input.url : String(input);
	try {
		return new URL(raw, win.location?.origin).toString();
	} catch {
		return raw; // Fail closed: Rust withholds the header for this value.
	}
}

/** The Rust command returns a JSON object of string headers (empty when the
 *  URL is outside the same-origin `/api` surface). Ignore anything else. */
function normalizeDesktopApiHeaders(raw: unknown): DesktopApiHeaders {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(raw)) {
		if (typeof value === "string") headers[name] = value;
	}
	return headers;
}

/** Exactly one IPC call per request. A build without the command still works —
 *  it simply sends unauthenticated requests instead of breaking all traffic. */
function desktopApiHeadersFor(invoke: TauriInvoke, url: string): Promise<DesktopApiHeaders> {
	return Promise.resolve()
		.then(() => invoke<unknown>(DESKTOP_API_HEADERS_COMMAND, { url }))
		.then(normalizeDesktopApiHeaders)
		.catch(() => ({}));
}

const wrappedFetchWindows = new WeakSet<object>();
const patchedXhrPrototypes = new WeakSet<object>();

/**
 * Install the desktop capability header injection. Called only from
 * `installTauriBridge`, i.e. only when the Tauri IPC global is present.
 *
 * The original `fetch` is captured once and invoked directly on the original
 * receiver, so the wrapper never calls itself. Both existing request headers
 * (from a `Request` and from `init`) are preserved, and the desktop header
 * returned by Rust wins — Rust, not the renderer, decides whether the URL is
 * allowed to receive the secret.
 */
export function installDesktopApiFetch(win: LhWindowLike, invoke: TauriInvoke): boolean {
	if (wrappedFetchWindows.has(win) || typeof win.fetch !== "function") return false;
	const originalFetch = win.fetch;
	wrappedFetchWindows.add(win);

	const wrappedFetch: typeof globalThis.fetch = function (this: unknown, input, init) {
		const url = desktopApiUrl(input, win);
		return desktopApiHeadersFor(invoke, url).then((headers) => {
			if (Object.keys(headers).length === 0) return originalFetch.call(this, input, init);
			const merged = new Headers(isRequestLike(input) ? input.headers : undefined);
			if (init?.headers) {
				new Headers(init.headers).forEach((value, name) => merged.set(name, value));
			}
			for (const [name, value] of Object.entries(headers)) merged.set(name, value);
			// Passing the original input plus an `init` keeps the body, signal,
			// mode and all other fetch options intact (no Request re-cloning).
			return originalFetch.call(this, input, { ...init, headers: merged });
		});
	};
	win.fetch = wrappedFetch;

	installDesktopApiXhr(win, invoke);
	return true;
}

interface XhrState {
	url: string;
	callerHeaders: Set<string>;
}
const xhrStates = new WeakMap<XMLHttpRequest, XhrState>();

/**
 * `XMLHttpRequest` has no asynchronous header hook: `setRequestHeader` is
 * synchronous and headers are committed by `send`. Mirror Electron's
 * `onBeforeSendHeaders` by recording the URL in `open`, remembering headers
 * the app set itself, and deferring `send` until the IPC result is available.
 * `send` still returns void to callers in practice; the Promise here is an
 * implementation detail. A caller-supplied copy of the capability header is
 * never duplicated/overridden.
 */
function installDesktopApiXhr(win: LhWindowLike, invoke: TauriInvoke): void {
	const ctor = win.XMLHttpRequest;
	if (!ctor || patchedXhrPrototypes.has(ctor.prototype)) return;
	const proto = ctor.prototype;
	patchedXhrPrototypes.add(proto);
	const originalOpen = proto.open;
	const originalSetHeader = proto.setRequestHeader;
	const originalSend = proto.send;

	proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
		xhrStates.set(this, { url: desktopApiUrl(url, win), callerHeaders: new Set() });
		return (originalOpen as unknown as (...args: unknown[]) => void).call(this, method, url, ...rest);
	} as typeof proto.open;

	proto.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
		xhrStates.get(this)?.callerHeaders.add(name.toLowerCase());
		return originalSetHeader.call(this, name, value);
	} as typeof proto.setRequestHeader;

	proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
		const state = xhrStates.get(this);
		if (!state) return originalSend.call(this, body);
		return desktopApiHeadersFor(invoke, state.url).then((headers) => {
			for (const [name, value] of Object.entries(headers)) {
				if (!state.callerHeaders.has(name.toLowerCase())) {
					originalSetHeader.call(this, name, value);
				}
			}
			return originalSend.call(this, body);
		});
	} as typeof proto.send;
}

const wrappedEventSourceWindows = new WeakSet<object>();

/**
 * `EventSource` cannot set request headers, but the server's proxy requires
 * the desktop capability on every `/api` request — including the SSE channel
 * (`/api/events`) that drives notifications. Electron injects it in the main
 * process for all requests; reproduce that here with a small SSE client over
 * the *already wrapped* `fetch`. Only named events, open/error and reconnect
 * are needed by the renderer, so no new server protocol is introduced.
 */
export function installDesktopApiEventSource(win: LhWindowLike): boolean {
	if (wrappedEventSourceWindows.has(win)
		|| typeof win.EventSource !== "function"
		|| typeof win.fetch !== "function") return false;
	wrappedEventSourceWindows.add(win);

	class DesktopApiEventSource extends EventTarget {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		static readonly CLOSED = 2;
		readonly CONNECTING = 0;
		readonly OPEN = 1;
		readonly CLOSED = 2;
		readyState = 0;
		withCredentials: boolean;
		url: string;
		onopen: ((event: Event) => void) | null = null;
		onmessage: ((event: MessageEvent) => void) | null = null;
		onerror: ((event: Event) => void) | null = null;
		private controller: AbortController | null = null;
		private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
		private timer: ReturnType<typeof setTimeout> | null = null;
		private retry = 3000;

		constructor(url: string | URL, init?: EventSourceInit) {
			super();
			try { this.url = new URL(String(url), win.location?.origin).toString(); }
			catch { this.url = String(url); }
			this.withCredentials = init?.withCredentials === true;
			void this.connect();
		}

		private emit(name: string, event: Event): void {
			const self = this as unknown as EventSource;
			if (name === "open") this.onopen?.call(self, event);
			else if (name === "message") this.onmessage?.call(self, event as MessageEvent);
			else if (name === "error") this.onerror?.call(self, event);
			this.dispatchEvent(event);
		}

		private sseEvent(name: string, data: string, lastEventId: string): Event {
			const event = new Event(name) as MessageEvent;
			let origin = win.location?.origin ?? "";
			try { origin = new URL(this.url).origin; } catch { /* keep the renderer origin */ }
			Object.defineProperties(event, {
				data: { value: data },
				lastEventId: { value: lastEventId },
				origin: { value: origin },
			});
			return event;
		}

		private async connect(): Promise<void> {
			if (this.readyState === this.CLOSED) return;
			const controller = new AbortController();
			this.controller = controller;
			try {
				const response = await win.fetch!(this.url, {
					headers: { accept: "text/event-stream", "cache-control": "no-cache" },
					cache: "no-store",
					credentials: this.withCredentials ? "include" : "same-origin",
					signal: controller.signal,
				});
				if (this.controller !== controller || this.readyState === this.CLOSED) return;
				if (!response.ok || !response.body) throw new Error(`SSE stream failed: ${response.status}`);

				this.readyState = this.OPEN;
				this.emit("open", new Event("open"));
				const reader = response.body.getReader();
				this.reader = reader;
				const decoder = new TextDecoder();
				let buffer = "";
				let name = "message";
				let data = "";
				let lastEventId = "";
				while (this.readyState === this.OPEN) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					let end = buffer.indexOf("\n\n");
					while (end !== -1) {
						const frame = buffer.slice(0, end);
						buffer = buffer.slice(end + 2);
						for (const line of frame.split("\n")) {
							if (!line || line.startsWith(":")) continue;
							const colon = line.indexOf(":");
							const field = colon === -1 ? line : line.slice(0, colon);
							let fieldValue = colon === -1 ? "" : line.slice(colon + 1);
							if (fieldValue.startsWith(" ")) fieldValue = fieldValue.slice(1);
							if (field === "event") name = fieldValue || "message";
							else if (field === "data") data += `${fieldValue}\n`;
							else if (field === "id") lastEventId = fieldValue;
							else if (field === "retry" && /^\d+$/.test(fieldValue)) this.retry = Number(fieldValue);
						}
						if (data) {
							this.emit(name, this.sseEvent(name, data.replace(/\n$/, ""), lastEventId));
							data = "";
							name = "message";
						}
						end = buffer.indexOf("\n\n");
					}
				}
				void reader.cancel().catch(() => {});
				if (this.reader === reader) this.reader = null;
			} catch {
				// A dropped stream is an error, not a terminal state: reconnect.
			}
			if (this.controller === controller) this.controller = null;
			if (this.readyState === this.CLOSED) return;
			this.readyState = this.CONNECTING;
			this.emit("error", new Event("error"));
			this.timer = setTimeout(() => {
				this.timer = null;
				void this.connect();
			}, this.retry);
		}

		close(): void {
			if (this.readyState === this.CLOSED) return;
			this.readyState = this.CLOSED;
			if (this.timer !== null) clearTimeout(this.timer);
			this.timer = null;
			this.controller?.abort();
			this.controller = null;
			void this.reader?.cancel().catch(() => {});
			this.reader = null;
		}
	}

	Object.defineProperty(win, "EventSource", {
		value: DesktopApiEventSource,
		configurable: true,
		writable: true,
	});
	return true;
}

/**
 * Resolve only a same-origin, server-issued subscription sign-in action.
 * Matches the web transport's own validation to the character; an invalid
 * action is rejected before it can reach a shell/browser opener.
 */
export function resolveBrowserAction(action: string, origin: string): string | null {
	if (!/^\/api\/subscriptions\/browser\?id=[0-9a-f-]{36}$/.test(action)) return null;
	try {
		return new URL(action, origin).toString();
	} catch {
		return null;
	}
}

/**
 * Tauri webviews do not expose a File's OS backing path (unlike Electron's
 * webUtils). Return it only when the platform actually supplies one; a throw
 * makes `pathsForFiles`/the drop zone skip that file instead of inventing a
 * name, exactly as Electron's empty path is skipped.
 */
export function filePathFor(file: File): string {
	const supplied = (file as File & { path?: unknown }).path;
	if (typeof supplied === "string" && supplied.length > 0) return supplied;
	throw new Error("No native file path is available for this file.");
}

export interface TauriBridgeDeps {
	invoke: TauriInvoke;
	listen: TauriListen;
	/** Synchronous fallback, refined asynchronously by the installer. */
	platform: string;
	/** Web transports are the single subscriptions implementation in Tauri. */
	chatgpt: ChatGPTControlBridge;
	subscriptions: NativeSubscriptionControlBridge;
	openSubscriptionBrowser?: (action: string) => Promise<void>;
}

/**
 * Pure factory: every method maps to one `lh_*` command or one `lh:*` event.
 * Fire-and-forget methods swallow IPC failures so a missing Rust command
 * can never throw into a React effect; value-returning methods reject, which
 * their callers already handle (`.catch` / try–catch).
 */
export function createLhBridge(deps: TauriBridgeDeps): LhBridge {
	const { invoke, listen, platform } = deps;

	/** Tauri listeners are registered asynchronously; a subscriber may leave
	 *  before `listen` resolves. Unlisten immediately in that case. Both the
	 *  colon (Electron-compatible) and hyphen (Rust) event spellings are
	 *  registered so either `emit` reaches the callback. */
	const subscribe = <T>(event: string, cb: (payload: T) => void): (() => void) => {
		const offs: Array<() => void> = [];
		let disposed = false;
		for (const name of eventAliases(event)) {
			void listen<T>(name, (payload) => { if (!disposed) cb(payload); }).then((fn) => {
				offs.push(fn);
				if (disposed) fn();
			}).catch(() => {});
		}
		return () => { disposed = true; for (const off of offs) off(); };
	};

	/** Native change pushes join the same fan-out the web transports listen
	 *  on. One listener per event per bridge: every `onChange` subscriber is a
	 *  member of that fan-out, so one push reaches each of them exactly once. */
	subscribe<void>(LH_EVENTS.chatgptChanged, () => emitSubscriptionChange());
	subscribe<void>(LH_EVENTS.subscriptionsChanged, () => emitSubscriptionChange());

	const chatgpt: ChatGPTControlBridge = {
		...deps.chatgpt,
		onChange: (cb) => deps.chatgpt.onChange(cb),
	};
	const subscriptions: NativeSubscriptionControlBridge = {
		...deps.subscriptions,
		onChange: (cb) => deps.subscriptions.onChange(cb),
	};

	// Like the preload: buffer menu requests that arrive before React mounts.
	let pendingSection: string | null = null;
	let settingsListener: ((section: string) => void) | null = null;
	let receivedLivePush = false;
	const deliverSettings = (section: string) => {
		if (settingsListener) settingsListener(section);
		else pendingSection = section;
	};
	for (const name of eventAliases(LH_EVENTS.openSettings)) {
		void listen<string>(name, (section) => {
			receivedLivePush = true;
			deliverSettings(section);
		}).catch(() => {});
	}
	// Rust buffers a menu/deep-link request that arrived before the webview
	// installed its listeners (a real race while the bundled server boots).
	// Flush that snapshot once, but only if no live push has landed: comparing
	// section strings is not enough — a newer push to a *different* section
	// would otherwise be overwritten by the stale snapshot.
	void invoke<string | null>(LH_COMMANDS.takeOpenSettings).then((section) => {
		if (typeof section !== "string" || section.length === 0) return;
		if (receivedLivePush) return;
		deliverSettings(section);
	}).catch(() => {});

	return {
		platform,
		getPathForFile: filePathFor,
		chooseAttachmentFolder: () => invoke<string | null>(LH_COMMANDS.chooseAttachmentFolder),
		captureScreen: () => invoke<string>(LH_COMMANDS.captureScreen),
		subscriptionTransport: "web",
		openSubscriptionBrowser: deps.openSubscriptionBrowser,
		chatgpt,
		subscriptions,
		expandWindow: () => { void invoke(LH_COMMANDS.expandWindow).catch(() => {}); },
		setAppearance: ({ mode, background }: { mode: ThemeMode; background: string }) => {
			void invoke(LH_COMMANDS.setAppearance, { appearance: { mode, background } }).catch(() => {});
		},
		onZoom: (cb) => subscribe<number>(LH_EVENTS.zoom, cb),
		getZoom: () => invoke<number>(LH_COMMANDS.getZoom),
		onPowerState: (cb) => subscribe<PowerState>(LH_EVENTS.powerState, cb),
		getPowerState: () => invoke<PowerState>(LH_COMMANDS.getPowerState),
		onUpdateStatus: (cb) => subscribe<UpdateState>(LH_EVENTS.updateStatus, cb),
		getUpdateState: () => invoke<UpdateState>(LH_COMMANDS.getUpdateState),
		checkForUpdates: () => invoke<void>(LH_COMMANDS.checkForUpdates),
		installUpdate: () => { void invoke(LH_COMMANDS.installUpdate).catch(() => {}); },
		getOpenAtLogin: () => invoke<boolean>(LH_COMMANDS.getOpenAtLogin),
		setOpenAtLogin: (on) => invoke<boolean>(LH_COMMANDS.setOpenAtLogin, { enabled: on }),
		onOpenSettings: (cb) => {
			settingsListener = cb;
			if (pendingSection !== null) {
				const section = pendingSection;
				pendingSection = null;
				cb(section);
			}
			return () => { if (settingsListener === cb) settingsListener = null; };
		},
	};
}

/** Install once, only under Tauri. An existing bridge (Electron preload, a
 *  test double, or a second bootstrap) is never overwritten. Returns whether
 *  a bridge was installed. */
export function installTauriBridge(
	win: LhWindowLike,
	deps: Pick<TauriBridgeDeps, "chatgpt" | "subscriptions" | "openSubscriptionBrowser">,
): boolean {
	if (!isTauriWindow(win) || win.lh) return false;
	const internals = win.__TAURI_INTERNALS__!;
	const invoke = internals.invoke!;
	const bridge = createLhBridge({
		invoke,
		listen: createTauriListen(internals, win.__TAURI_EVENT_PLUGIN_INTERNALS__),
		platform: detectPlatform(win.navigator),
		...deps,
	});
	win.lh = bridge;

	// The server rejects same-origin /api requests without the capability
	// header. Install here — the one Tauri-only path — so browser builds keep
	// their original fetch/XHR untouched.
	installDesktopApiFetch(win, invoke);
	installDesktopApiEventSource(win);

	// `platform` is needed synchronously by the shell chrome; refine the
	// navigator guess from Rust. A build without lh_platform just keeps it.
	void invoke<string>(LH_COMMANDS.platform).then((fromRust) => {
		if (typeof fromRust === "string" && fromRust.length > 0) {
			bridge.platform = fromRust;
			if (win.document?.documentElement?.dataset) {
				win.document.documentElement.dataset.lhPlatform = fromRust;
			}
		}
	}).catch(() => {});
	return true;
}
