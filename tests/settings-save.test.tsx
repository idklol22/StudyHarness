/**
 * T114 — every settings section saves through PUT /api/settings/<section>
 * and immediately shows the acknowledged, resolved value. The rail fix
 * (open the dialog in place) is covered in app-rail.test.tsx; here the
 * dialog itself is exercised with a stubbed transport: a theme card, a
 * model slot and a general toggle must each PUT the changed field and
 * re-render from the acknowledged record — no reload, no local-only state.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { BUILTIN_THEMES, DEFAULT_THEME, type ModelCatalogEntry, type UserSettings } from "../src/core/index.ts";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider, useSettingsDialog } from "../components/settings/settings-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;

const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(element, `missing ${id}`);
	return element;
};

const click = async (element: HTMLElement) => { await act(async () => element.click()); };

const catalog: ModelCatalogEntry[] = [{
	provider: "fixture", id: "fixture-model", name: "Fixture model",
	input: ["text", "image"], reasoning: false, supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192, maxTokens: 1024,
}];

afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined;
	globalThis.fetch = originalFetch;
});

it("theme, model and toggle each PUT their changed field and paint the acknowledged value", async () => {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		React, window: dom.window, self: dom.window, document: dom.document,
		Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	restore = installModalDom(dom);

	let stored: UserSettings = {
		version: 1,
		appearance: { theme: "default" },
		models: {},
		general: { focusFollowsMouse: false },
	};
	const writes: Array<{ section: string; body: unknown }> = [];
	globalThis.fetch = async (input, init) => {
		const url = String(input);
		if (init?.method === "PUT") {
			const section = url.slice("/api/settings/".length);
			const body = JSON.parse(String(init.body));
			writes.push({ section, body });
			stored = { ...stored, [section]: body };
			return Response.json({ settings: stored });
		}
		if (url === "/api/settings") return Response.json({ settings: stored });
		if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
		if (url === "/api/models") return Response.json({ models: catalog, slots: {}, providers: [] });
		if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (url === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (url === "/api/search") return Response.json({ available: false });
		if (url === "/api/usage") return Response.json({ total: { calls: 0 } });
		return Response.json({});
	};

	let settings!: ReturnType<typeof useSettingsDialog>;
	function Probe() { settings = useSettingsDialog(); return null; }
	root = createRoot(document.querySelector("#root")!);
	await act(async () => root!.render(
		<InteractionLayersProvider>
			<AppearanceProvider initialAppearance={stored.appearance} initialTheme={DEFAULT_THEME}>
				<SettingsDialogProvider><Probe /></SettingsDialogProvider>
			</AppearanceProvider>
		</InteractionLayersProvider>,
	));

	// 1. Appearance: picking a theme writes the whole appearance section and
	//    the active card + header immediately reflect the acknowledged value.
	await act(async () => settings.open("appearance"));
	const mocha = BUILTIN_THEMES.find(theme => theme.id === "catppuccin-mocha")!;
	await click(byTest(`theme-card-${mocha.id}`));
	assert.deepEqual(writes.at(-1), { section: "appearance", body: { theme: mocha.id } });
	assert.equal(byTest(`theme-card-${mocha.id}`).getAttribute("aria-pressed"), "true");
	assert.match(byTest("theme-hint").textContent ?? "", new RegExp(mocha.name));

	// 2. Agent: picking a model slot writes the models section and the slot
	//    trigger immediately names the acknowledged model — no reload.
	await act(async () => settings.open("agent"));
	await click(byTest("slot-model-strong"));
	await click(byTest("model-option-fixture-model"));
	assert.deepEqual(writes.at(-1), {
		section: "models",
		body: { strong: { model: { provider: "fixture", id: "fixture-model" }, thinkingLevel: "off" } },
	});
	assert.match(byTest("slot-model-strong").textContent ?? "", /fixture-model/);

	// 3. General: flipping a toggle writes the changed field and the switch
	//    immediately shows the acknowledged value.
	await act(async () => settings.open("general"));
	await click(byTest("toggle-focus-follows-mouse"));
	assert.deepEqual(writes.at(-1), { section: "general", body: { focusFollowsMouse: true } });
	assert.equal(byTest("toggle-focus-follows-mouse").getAttribute("aria-checked"), "true");

	assert.equal(writes.length, 3, "one PUT per changed control");
});
