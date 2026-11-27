/**
 * T114 — every RECORD-BACKED settings control sends PUT /api/settings/<section>
 * and immediately shows the acknowledged, resolved value. A theme card, a
 * model slot, number inputs, prompt switches/segments, folder restrictions,
 * compaction/graph toggles and the select all go through the dialog's single
 * `write()` seam: the stub below deliberately NORMALIZES (or rejects) the
 * request, so asserting the painted value matches the ACK — not the click —
 * proves there is no optimistic local state. The final test pins the audited
 * exclusions (device-local / OS-level / own-API controls emit no such PUT).
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	BUILTIN_THEMES,
	CLAUDE_CODE_MINIMUM_VERSION,
	DEFAULT_THEME,
	IDLE_FADE_STORAGE_KEY,
	type ModelCatalogEntry,
	type UserSettings,
} from "../src/core/index.ts";
import { PROMPT_IN_USE_HINT } from "../components/settings/agent-section.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider, useSettingsDialog } from "../components/settings/settings-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";

const catalog: ModelCatalogEntry[] = [{
	provider: "fixture", id: "fixture-model", name: "Fixture model",
	input: ["text", "image"], reasoning: false, supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192, maxTokens: 1024,
}];
const PROMPT_PATH = "teacher-intro";
const originalFetch = globalThis.fetch;

type SectionBody = Record<string, unknown>;
type FixtureOptions = {
	initial?: UserSettings;
	/** Return the canonical SECTION value the server stored (may differ from the body). */
	normalize?: (section: string, body: SectionBody, count: number) => SectionBody | undefined;
	/** Return a rejection Response to simulate a 400 or an ACK without `settings`. */
	reject?: (section: string, body: SectionBody, count: number) => Response | null;
	/** A native bridge, when the test exercises an OS-level control. */
	bridge?: Record<string, unknown>;
};

type Fixture = Awaited<ReturnType<typeof fixture>>;
let disposeActive: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeActive?.(); disposeActive = undefined; });

async function fixture(options: FixtureOptions = {}) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	// React's input-event feature detection falls back to polling unless the
	// synthetic document advertises `oninput` (as a browser document does).
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	Object.defineProperty(dom.document, "onchange", { configurable: true, value: null });
	const globals: Record<string, unknown> = {
		React, window: dom.window, self: dom.window, document: dom.document,
		Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModal = installModalDom(dom);
	// linkedom inputs have no `validity`; the worker-concurrency row's blur
	// guard reads `badInput`, so give the synthetic DOM the browser shape.
	const validityDescriptor = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "validity");
	Object.defineProperty(dom.window.HTMLInputElement.prototype, "validity", {
		configurable: true,
		get: () => ({ badInput: false, valid: true, valueMissing: false }),
	});
	// Without a type attribute linkedom reports `null`; a browser reports
	// "text", which React needs to treat the input as a text control.
	const typeDescriptor = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type");
	Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
		configurable: true,
		get() { return this.getAttribute("type") ?? "text"; },
		set(value: string) { this.setAttribute("type", value); },
	});

	let stored: UserSettings = {
		version: 1,
		appearance: { theme: "default" },
		models: {},
		general: { focusFollowsMouse: false },
		...options.initial,
	};
	const writes: Array<{ section: string; body: SectionBody }> = [];
	const promptOps: string[] = [];
	let promptFileExists = true;
	const storage = new Map<string, string>();
	const storageCalls: string[] = [];
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem(key: string) { storageCalls.push(`get:${key}`); return storage.get(key) ?? null; },
			setItem(key: string, value: string) { storageCalls.push(`set:${key}`); storage.set(key, String(value)); },
			removeItem(key: string) { storageCalls.push(`remove:${key}`); storage.delete(key); },
			clear() { storageCalls.push("clear"); storage.clear(); },
		},
	});
	if (options.bridge) Object.defineProperty(dom.window, "lh", { configurable: true, value: options.bridge });

	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		// Prompt TEXT files own a separate API (not the settings record).
		if (url.startsWith(`/api/settings/prompts/${PROMPT_PATH}`)) {
			promptOps.push(`${init?.method ?? "GET"}:${url}`);
			promptFileExists = init?.method !== "DELETE";
			return Response.json({ ok: true });
		}
		if (init?.method === "PUT" && url.startsWith("/api/settings/")) {
			const section = url.slice("/api/settings/".length);
			const body = JSON.parse(String(init.body)) as SectionBody;
			const count = writes.push({ section, body });
			const rejected = options.reject?.(section, body, count) ?? null;
			if (rejected) return rejected;
			const normalized = options.normalize?.(section, body, count);
			stored = { ...stored, [section]: normalized ?? body };
			return Response.json({ settings: stored });
		}
		if (url === "/api/settings") return Response.json({ settings: stored });
		if (url === "/api/settings/prompts") {
			// The prompt switches' painted truth is this view; its `enabled`
			// flags derive from the acknowledged agent record, not local state.
			return Response.json({
				teacher: [{
					path: PROMPT_PATH, sourceText: "Original instructions",
					overrideText: promptFileExists ? "My instructions" : null,
					enabled: stored.agent?.prompts?.[PROMPT_PATH] === true, shared: false,
				}],
				prober: [], practice: [],
			});
		}
		if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
		if (url === "/api/models") return Response.json({ models: catalog, slots: {}, providers: [] });
		if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (url === "/api/search") return Response.json({ available: false, engine: null, reason: "No search engine is configured." });
		if (url === "/api/usage") return Response.json({ total: { calls: 0 } });
		if (url === "/api/claude-code") return Response.json({ state: "not-found", version: null, minimumVersion: CLAUDE_CODE_MINIMUM_VERSION });
		return Response.json({});
	}) as typeof fetch;

	// Import react-dom AFTER the synthetic DOM exists: importing it earlier
	// freezes React's `canUseDOM` false and silently kills controlled onChange.
	const { createRoot } = await import("react-dom/client");
	let settings!: ReturnType<typeof useSettingsDialog>;
	function Probe() { settings = useSettingsDialog(); return null; }
	const root = createRoot(document.querySelector("#root")!);
	await act(async () => root.render(
		<InteractionLayersProvider>
			<AppearanceProvider initialAppearance={stored.appearance} initialTheme={DEFAULT_THEME}>
				<SettingsDialogProvider><Probe /></SettingsDialogProvider>
			</AppearanceProvider>
		</InteractionLayersProvider>,
	));

	const byTest = (id: string) => {
		const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		assert(element, `missing ${id}`);
		return element;
	};
	const click = async (element: HTMLElement) => { await act(async () => element.click()); };
	const open = async (section: string) => { await act(async () => settings.open(section)); };
	const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
		await act(async () => {
			input.focus();
			// React tracks controlled values on the instance; bypass that
			// tracker with the prototype setter so onChange really fires.
			const proto = input instanceof dom.window.HTMLTextAreaElement
				? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
			const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
			if (setter) setter.call(input, value); else input.value = value;
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
	};
	/** CommitInput commits on blur; focusout is React's blur event. */
	const commit = async (input: HTMLInputElement, value: string) => {
		await type(input, value);
		await act(async () => { input.dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); });
	};
	const select = async (element: HTMLSelectElement, value: string) => {
		await act(async () => {
			Object.defineProperty(element, "value", { configurable: true, writable: true, value });
			element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
	};
	const buttonIn = (parent: HTMLElement, text: string) => {
		const button = [...parent.querySelectorAll("button")].find(b => b.textContent?.trim() === text);
		assert(button, `missing button ${text}`);
		return button as HTMLElement;
	};
	const dispose = async () => {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 5));
		restoreModal();
		if (validityDescriptor) Object.defineProperty(dom.window.HTMLInputElement.prototype, "validity", validityDescriptor);
		else Reflect.deleteProperty(dom.window.HTMLInputElement.prototype, "validity");
		if (typeDescriptor) Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", typeDescriptor);
		else Reflect.deleteProperty(dom.window.HTMLInputElement.prototype, "type");
		globalThis.fetch = originalFetch;
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	disposeActive = dispose;
	return {
		dom, byTest, click, open, type, commit, select, buttonIn,
		writes, promptOps, storage, storageCalls,
		stored: () => stored,
		dispose,
	};
}

it("theme, model and toggle PUT their changed field and paint the ACK, not the click", async () => {
	const f: Fixture = await fixture({
		normalize: (section, body) => {
			if (section === "appearance") return { theme: "catppuccin-macchiato" };
			if (section === "models") return { strong: { model: { provider: "fixture", id: "fixture-normalized" }, thinkingLevel: "off" } };
			if (section === "general") return { focusFollowsMouse: false }; // server kept the old value
			return body;
		},
	});
	const mocha = BUILTIN_THEMES.find(theme => theme.id === "catppuccin-mocha")!;
	const macchiato = BUILTIN_THEMES.find(theme => theme.id === "catppuccin-macchiato")!;

	// Appearance: the clicked card does not win — the normalized ACK does.
	await f.open("appearance");
	await f.click(f.byTest(`theme-card-${mocha.id}`));
	assert.deepEqual(f.writes.at(-1), { section: "appearance", body: { theme: mocha.id } });
	assert.equal(f.byTest(`theme-card-${mocha.id}`).getAttribute("aria-pressed"), "false");
	assert.equal(f.byTest(`theme-card-${macchiato.id}`).getAttribute("aria-pressed"), "true");
	assert.match(f.byTest("theme-hint").textContent ?? "", new RegExp(macchiato.name));

	// Models: the slot names the acknowledged model id, not the picked one.
	await f.open("agent");
	await f.click(f.byTest("slot-model-strong"));
	await f.click(f.byTest("model-option-fixture-model"));
	assert.deepEqual(f.writes.at(-1), {
		section: "models",
		body: { strong: { model: { provider: "fixture", id: "fixture-model" }, thinkingLevel: "off" } },
	});
	assert.match(f.byTest("slot-model-strong").textContent ?? "", /fixture-normalized/);
	assert.doesNotMatch(f.byTest("slot-model-strong").textContent ?? "", /fixture-model/);

	// General: a toggle the server normalized back to its old value stays off.
	await f.open("general");
	await f.click(f.byTest("toggle-focus-follows-mouse"));
	assert.deepEqual(f.writes.at(-1), { section: "general", body: { focusFollowsMouse: true } });
	assert.equal(f.byTest("toggle-focus-follows-mouse").getAttribute("aria-checked"), "false");
	assert.equal(f.writes.length, 3, "one PUT per changed control");
});

it("a rejected PUT (400, or 200 without settings) keeps the old value and shows the error", async () => {
	const f: Fixture = await fixture({
		reject: (_section, _body, count) => count === 1
			? new Response(JSON.stringify({ error: "server refused" }), { status: 400 })
			: Response.json({}),
	});
	await f.open("general");
	assert.equal(f.byTest("toggle-focus-follows-mouse").getAttribute("aria-checked"), "false");
	await f.click(f.byTest("toggle-focus-follows-mouse"));
	assert.deepEqual(f.writes.at(-1), { section: "general", body: { focusFollowsMouse: true } });
	assert.equal(f.byTest("toggle-focus-follows-mouse").getAttribute("aria-checked"), "false", "a 400 never paints the click");
	assert.match(f.byTest("settings-error").textContent ?? "", /general: server refused/);
	await f.click(f.byTest("toggle-focus-follows-mouse"));
	assert.equal(f.byTest("toggle-focus-follows-mouse").getAttribute("aria-checked"), "false", "an ACK without settings never paints the click");
	assert.match(f.byTest("settings-error").textContent ?? "", /Could not confirm saved settings/);
	assert.equal(f.stored().general?.focusFollowsMouse, false);
});

it("number inputs PUT and repaint the server's canonical value (no clamp-by-click)", async () => {
	const f: Fixture = await fixture({
		initial: {
			version: 1,
			appearance: { theme: "default", proseFontSize: 16, mdRendering: { headingWeight: 900 } },
			graph: { extractionChunkTokens: 4096, enabled: true, rendering: true },
		},
		normalize: (section, body) => {
			if (section === "agent") return { ...body, workerRequestConcurrency: 12 };
			if (section === "compaction") return { ...body, thresholdTokens: 50000 };
			if (section === "appearance") return {
				...body, proseFontSize: 18,
				mdRendering: { ...(body.mdRendering as object), headingWeight: 700 },
			};
			if (section === "graph") return { ...body, extractionChunkTokens: 900 };
			return body;
		},
	});
	await f.open("agent");
	await f.commit(f.byTest("input-worker-request-concurrency") as HTMLInputElement, "23");
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { workerRequestConcurrency: 23 } });
	assert.equal((f.byTest("input-worker-request-concurrency") as HTMLInputElement).value, "12");
	await f.commit(f.byTest("input-compaction-threshold") as HTMLInputElement, "60000");
	assert.deepEqual(f.writes.at(-1), { section: "compaction", body: { thresholdTokens: 60000 } });
	assert.equal((f.byTest("input-compaction-threshold") as HTMLInputElement).value, "50000");
	assert.match(f.byTest("compaction-row-threshold").textContent ?? "", /50000 tok/);

	await f.open("appearance");
	await f.commit(f.byTest("input-prose-size") as HTMLInputElement, "20");
	assert.equal((f.writes.at(-1)!.body as { proseFontSize?: number }).proseFontSize, 20);
	assert.equal((f.byTest("input-prose-size") as HTMLInputElement).value, "18");
	await f.commit(f.byTest("input-heading-weight") as HTMLInputElement, "400");
	assert.equal(((f.writes.at(-1)!.body as { mdRendering: { headingWeight: number } }).mdRendering.headingWeight), 400);
	assert.equal((f.byTest("input-heading-weight") as HTMLInputElement).value, "700");

	await f.open("graph");
	await f.commit(f.byTest("input-chunk-tokens") as HTMLInputElement, "6000");
	assert.deepEqual(f.writes.at(-1), { section: "graph", body: { extractionChunkTokens: 6000, enabled: true, rendering: true } });
	assert.equal((f.byTest("input-chunk-tokens") as HTMLInputElement).value, "900");
});

it("prompt switches and segments PUT through the agent seam and repaint from the re-read", async () => {
	const f: Fixture = await fixture({
		normalize: (section, body, count) => {
			// The first switch attempt is normalized back OFF by the server.
			if (section === "agent" && (body.prompts as Record<string, boolean> | undefined)?.[PROMPT_PATH] === true) {
				return count === 1 ? { ...body, prompts: {} } : body;
			}
			return body;
		},
	});
	await f.open("agent");
	const toggleId = `toggle-prompt-${PROMPT_PATH}`;
	assert.equal(f.byTest(toggleId).getAttribute("aria-checked"), "false");
	await f.click(f.byTest(toggleId));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { prompts: { [PROMPT_PATH]: true } } });
	assert.equal(f.byTest(toggleId).getAttribute("aria-checked"), "false", "the normalized ACK (off) repaints, not the click");
	await f.click(f.byTest(toggleId));
	assert.equal(f.byTest(toggleId).getAttribute("aria-checked"), "true");
	assert.match(f.byTest(`prompt-row-${PROMPT_PATH}`).textContent ?? "", new RegExp(PROMPT_IN_USE_HINT));

	const segment = f.byTest(`prompt-segment-${PROMPT_PATH}`);
	await f.click(f.buttonIn(segment, "Show text"));
	await f.click(f.buttonIn(segment, "Delete"));
	assert.ok(f.promptOps.includes(`DELETE:/api/settings/prompts/${PROMPT_PATH}`));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { prompts: {} } }, "deleting the file auto-off's the switch through write()");
	assert.equal(f.byTest(toggleId).getAttribute("aria-checked"), "false");

	await f.type(f.byTest(`prompt-segment-${PROMPT_PATH}`).querySelector<HTMLTextAreaElement>('[aria-label="Your version of the instructions"]')!, "New instructions");
	await f.click(f.buttonIn(f.byTest(`prompt-segment-${PROMPT_PATH}`), "Save"));
	assert.ok(f.promptOps.includes(`PUT:/api/settings/prompts/${PROMPT_PATH}`));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { prompts: { [PROMPT_PATH]: true } } }, "saving the file auto-on's the switch through write()");
	assert.equal(f.byTest(toggleId).getAttribute("aria-checked"), "true");
});

it("folder restrictions PUT the whole fileAccess section and repaint the acknowledged folders", async () => {
	const f: Fixture = await fixture({
		normalize: (section, body) => {
			if (section !== "agent") return body;
			const fileAccess = body.fileAccess as { restricted?: boolean; folders?: string[] } | undefined;
			if (!fileAccess) return body;
			if (fileAccess.folders?.includes("~/study")) return { ...body, fileAccess: { ...fileAccess, folders: ["~/notes"] } };
			if (fileAccess.restricted === true) return { ...body, fileAccess: { ...fileAccess, restricted: false } };
			return body;
		},
	});
	await f.open("agent");
	await f.type(f.byTest("file-access-add") as HTMLInputElement, "~/study");
	await f.click(f.byTest("file-access-add-button"));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { fileAccess: { restricted: false, folders: ["~/study"] } } });
	const folders = () => [...document.querySelectorAll('[data-testid="file-access-folder"]')];
	assert.equal(folders().length, 1);
	assert.match(folders()[0]!.textContent ?? "", /~\/notes/, "the acknowledged folder list is painted");
	assert.doesNotMatch(folders()[0]!.textContent ?? "", /~\/study/, "the typed path is not painted optimistically");

	await f.click(f.byTest("toggle-restrict-to-listed-folders"));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { fileAccess: { restricted: true, folders: ["~/notes"] } } });
	assert.equal(f.byTest("toggle-restrict-to-listed-folders").getAttribute("aria-checked"), "false", "the server's normalized restriction wins");
	await f.click(f.byTest("file-access-remove"));
	assert.deepEqual(f.writes.at(-1), { section: "agent", body: { fileAccess: { restricted: false, folders: [] } } });
	assert.equal(folders().length, 0);
});

it("graph tools, quiz, tool, compaction and graph controls PUT and repaint the ACK", async () => {
	const f: Fixture = await fixture({
		normalize: (section, body) => {
			if (section === "agent") {
				const next = { ...body };
				if (next.graphTools) next.graphTools = { enabled: true };
				if (next.tools) next.tools = { ...(next.tools as object), explain: false, research: true };
				return next;
			}
			if (section === "compaction") return { ...body, includeReasoning: false };
			if (section === "graph") return { ...body, enabled: true, rendering: true, updateMode: "daily" };
			return body;
		},
	});
	await f.open("agent");
	const switchIn = (id: string) => f.byTest(id).querySelector<HTMLElement>('[role="switch"]')!;

	const lastWrite = () => {
		const write = f.writes.at(-1)!;
		return { section: write.section, body: write.body as Record<string, unknown> };
	};

	await f.click(switchIn("graph-tools-row"));
	assert.equal(lastWrite().section, "agent");
	assert.deepEqual(lastWrite().body.graphTools, { enabled: false });
	assert.equal(switchIn("graph-tools-row").getAttribute("aria-checked"), "true");

	await f.click(f.byTest("quiz-mechanics-free"));
	assert.equal((lastWrite().body.tools as Record<string, unknown>).explain, true);
	assert.equal(f.byTest("quiz-mechanics-free").getAttribute("aria-checked"), "false");
	assert.equal(f.byTest("quiz-mechanics-choice").getAttribute("aria-checked"), "true");

	await f.click(switchIn("tool-row-research"));
	assert.equal((lastWrite().body.tools as Record<string, unknown>).research, false);
	assert.equal(switchIn("tool-row-research").getAttribute("aria-checked"), "true");

	await f.click(switchIn("compaction-row-reasoning"));
	assert.equal(lastWrite().section, "compaction");
	assert.equal(lastWrite().body.includeReasoning, true);
	assert.equal(switchIn("compaction-row-reasoning").getAttribute("aria-checked"), "false");

	await f.open("graph");
	await f.click(switchIn("graph-row-enabled"));
	assert.equal(lastWrite().section, "graph");
	assert.equal(lastWrite().body.enabled, false);
	assert.equal(switchIn("graph-row-enabled").getAttribute("aria-checked"), "true");
	await f.click(switchIn("graph-row-rendering"));
	assert.equal(lastWrite().body.rendering, false);
	assert.equal(switchIn("graph-row-rendering").getAttribute("aria-checked"), "true");
	await f.select(f.byTest("input-update-mode") as HTMLSelectElement, "manual");
	assert.equal(lastWrite().body.updateMode, "manual");
	// linkedom's select has no value setter, so the browser-visible paint is
	// the selected <option> — which React sets from the acknowledged record.
	const selectedMode = [...f.byTest("input-update-mode").querySelectorAll("option")]
		.find(option => option.hasAttribute("selected"));
	assert.equal(selectedMode?.getAttribute("value"), "daily", "the server's daily mode is painted, not the click");
});

it("the Claude Code opt-in in the Keys section PUTs through the same write seam", async () => {
	const f: Fixture = await fixture({
		initial: { version: 1, claudeCode: { enabled: false } },
		normalize: (section) => section === "claudeCode" ? { enabled: false } : undefined,
	});
	await f.open("keys");
	const toggle = () => f.byTest("claude-code-installation").querySelector<HTMLElement>('[role="switch"]')!;
	assert.equal(toggle().getAttribute("aria-checked"), "false");
	await f.click(toggle());
	assert.deepEqual(f.writes.at(-1), { section: "claudeCode", body: { enabled: true } });
	assert.equal(toggle().getAttribute("aria-checked"), "false", "the normalized ACK — not the click — is painted");
});

it("device-local / OS-level controls are excluded: no PUT /api/settings", async () => {
	const setLogin: boolean[] = [];
	const f: Fixture = await fixture({
		bridge: {
			platform: "darwin",
			getOpenAtLogin: async () => false,
			setOpenAtLogin: async (on: boolean) => { setLogin.push(on); return on; },
		},
	});
	await f.open("general");
	const idle = f.byTest("toggle-dim-idle-follow-ups");
	assert.equal(idle.getAttribute("aria-checked"), "true");
	await f.click(idle);
	assert.equal(idle.getAttribute("aria-checked"), "false");
	assert.equal(f.storage.get(IDLE_FADE_STORAGE_KEY), "false", "idle fade is a device-local localStorage opt-out");

	const login = f.byTest("toggle-open-at-login");
	assert.equal(login.getAttribute("aria-checked"), "false");
	await f.click(login);
	assert.deepEqual(setLogin, [true], "the OS login item is changed through the native bridge");
	assert.equal(f.byTest("toggle-open-at-login").getAttribute("aria-checked"), "true");

	await f.open("keyboard");
	await f.click(f.byTest("kbd-reset-all"));
	assert.ok(f.storageCalls.includes("remove:lh:keymap"), "key bindings are stored on this device");
	assert.deepEqual(f.writes, [], "none of the audited exclusions PUT /api/settings");
});
