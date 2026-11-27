/**
 * 02-T115 — the single Style switch (Glass | Minimal).
 *
 * Style is only a face over `appearance.glassPanels`: Glass = true (the
 * factory), Minimal = false. `glassEffects` keeps its own meaning on the
 * separate "Animated background" row. First paint still comes from
 * `readThemeBoot().glassAttr`; the provider flips the same attribute live.
 *
 * Hermetic: LH_DATA_DIR is set BEFORE the server modules are imported.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseHTML } from "linkedom";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-t115-style-"));
process.env.LH_DATA_DIR = TMP_DATA;
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const { DEFAULT_THEME, FACTORY_SETTINGS, glassPanelAttr, resolveSettings, sanitizeUserSettings } =
	await import("../src/core/index.ts");
const { readThemeBoot, writeSettingsRecord } = await import("../src/server/index.ts");
const { composeStyle, styleFromAppearance } = await import("../components/settings/appearance-section.tsx");

describe("Style <-> glassPanels mapping", () => {
	it("Glass is the default; Minimal is exactly glassPanels:false", () => {
		assert.equal(FACTORY_SETTINGS.appearance.glassPanels, true);
		for (const appearance of [undefined, {}, { glassEffects: true }, { glassPanels: true }]) {
			assert.equal(styleFromAppearance(appearance), "glass");
		}
		assert.equal(styleFromAppearance({ glassPanels: false }), "minimal");

		assert.deepEqual(composeStyle(undefined, "glass"), { glassPanels: true });
		assert.deepEqual(composeStyle(undefined, "minimal"), { glassPanels: false });
		for (const style of ["glass", "minimal"] as const) {
			assert.equal(styleFromAppearance(composeStyle(undefined, style)), style, `${style} round-trips`);
		}
	});

	it("a write keeps every sibling field and only replaces glassPanels", () => {
		const original = { theme: "midnight", glassEffects: true, glassPanels: true, proseFontSize: 20 };
		assert.deepEqual(composeStyle(original, "minimal"), {
			theme: "midnight", glassEffects: true, glassPanels: false, proseFontSize: 20,
		});
		assert.deepEqual(composeStyle({ ...original, glassPanels: false }, "glass"), original);
		assert.equal(styleFromAppearance(composeStyle(original, "minimal")) === "minimal", true);
		// The other toggle's field is untouched by a Style write.
		assert.equal(composeStyle(original, "minimal").glassEffects, true);
	});
});

describe("existing records", () => {
	it("glassPanels:false opens as Minimal through resolution, sanitizing and boot", () => {
		const record = sanitizeUserSettings({
			version: 1,
			appearance: { theme: "midnight", glassPanels: false, glassEffects: true },
		});
		assert.deepEqual(record?.appearance, { theme: "midnight", glassPanels: false, glassEffects: true });
		const resolved = resolveSettings(record).appearance;
		assert.equal(styleFromAppearance(resolved), "minimal");
		assert.equal(glassPanelAttr(resolved), "off");

		writeSettingsRecord({ version: 1, appearance: { theme: "midnight", glassPanels: false } });
		const boot = readThemeBoot();
		assert.equal(boot.appearance?.glassPanels, false);
		assert.equal(styleFromAppearance(boot.appearance), "minimal");
		assert.equal(boot.glassAttr, "off");

		// The legacy scene switch is still independent of Style.
		writeSettingsRecord({ version: 1, appearance: { theme: "midnight", glassEffects: true, glassPanels: false } });
		const withEffects = readThemeBoot();
		assert.equal(withEffects.appearance?.glassEffects, true);
		assert.equal(styleFromAppearance(withEffects.appearance), "minimal");
		assert.equal(withEffects.glassAttr, "off");
	});

	it("readThemeBoot's glassAttr is off for Minimal, on for Glass or an old record", () => {
		writeSettingsRecord({ version: 1, appearance: { glassPanels: false } });
		assert.equal(readThemeBoot().glassAttr, "off");

		writeSettingsRecord({ version: 1, appearance: { glassPanels: true } });
		assert.equal(readThemeBoot().glassAttr, "on");

		// A pre-T90 record has no field at all: Glass, as before.
		writeSettingsRecord({ version: 1, appearance: { theme: "default" } });
		const old = readThemeBoot();
		assert.equal(old.appearance?.glassPanels, undefined);
		assert.equal(styleFromAppearance(old.appearance), "glass");
		assert.equal(old.glassAttr, "on");
	});
});

describe("AppearanceSection", () => {
	it("renders the Style radiogroup and the Animated background switch; Minimal writes false and flips data-glass live", async () => {
		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const globals = globalThis as Record<string, unknown>;
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async (url: string) => {
				assert.equal(url, "/api/themes");
				return Response.json({ themes: [DEFAULT_THEME] });
			},
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}

		const { createRoot } = await import("react-dom/client");
		const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
		const { AppearanceProvider, useAppearance } = await import("../components/settings/appearance.tsx");
		const root = createRoot(document.getElementById("root")!);
		const writes: import("../src/core/index.ts").AppearanceSettings[] = [];

		function Panel() {
			const { appearance, onAppearanceChange } = useAppearance();
			return (
				<AppearanceSection
					appearance={appearance}
					onSectionChange={(next) => {
						writes.push(next);
						onAppearanceChange(next);
						return true;
					}}
				/>
			);
		}
		const { AppearanceSection } = await import("../components/settings/appearance-section.tsx");
		const radios = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="row-style"] [role="radio"]')];
		try {
			await act(async () => root.render(
				<InteractionLayersProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<Panel />
					</AppearanceProvider>
				</InteractionLayersProvider>,
			));

			const group = document.querySelector('[data-testid="row-style"] [role="radiogroup"]');
			assert.ok(group, "the Style row owns a radiogroup");
			assert.equal(group.getAttribute("aria-label"), "Style");
			assert.deepEqual(radios().map((r) => r.textContent), ["Glass", "Minimal"]);
			assert.deepEqual(radios().map((r) => [r.getAttribute("data-testid"), r.getAttribute("aria-checked")]), [
				["style-glass", "true"], ["style-minimal", "false"],
			]);
			assert.equal(document.querySelector('[data-testid="row-glass-panels"]'), null, "the old row is gone");
			assert.equal(document.querySelector('[data-testid="row-glass-effects"]'), null, "the old row is gone");

			const toggle = document.querySelector('[data-testid="row-animated-background"] [role="switch"]');
			assert.ok(toggle, "the Animated background row owns the glassEffects switch");
			assert.equal(toggle.getAttribute("aria-label"), "Animated background");
			assert.equal(toggle.getAttribute("aria-checked"), "false");
			assert.equal(document.documentElement.getAttribute("data-glass"), "on");

			await act(async () => radios()[1]!.click());
			assert.equal(writes.at(-1)?.glassPanels, false, "Minimal sends glassPanels:false");
			assert.equal(document.documentElement.getAttribute("data-glass"), "off", "the attribute moves live");
			assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "true"]);

			await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="toggle-animated-background"]')!.click());
			assert.equal(writes.at(-1)?.glassEffects, true);
			assert.equal(writes.at(-1)?.glassPanels, false, "the Style choice survives an animated-background write");
			assert.equal(document.documentElement.getAttribute("data-glass"), "off");

			await act(async () => radios()[0]!.click());
			assert.equal(writes.at(-1)?.glassPanels, true, "Glass sends glassPanels:true");
			assert.equal(document.documentElement.getAttribute("data-glass"), "on");
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete globals[key];
			}
		}
	});
});
