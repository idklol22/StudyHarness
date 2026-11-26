/**
 * 02-T90 — the independent, default-on "Glass panels" setting.
 *
 * Two contracts are pinned here: (1) glassPanels owns
 * `data-glass="on" | "off"` from first paint through live changes, and
 * (2) the legacy glassEffects tune is untouched — it still owns
 * `data-theme-glass="1" | "0"`, scenes and the accent glow.
 *
 * Hermetic: LH_DATA_DIR is set BEFORE any config-loading import (the
 * render-layout.test.tsx discipline), so every app module is dynamic.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-t90-glass-"));
process.env.LH_DATA_DIR = TMP_DATA;
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	FACTORY_SETTINGS,
	effectiveTune,
	glassPanelAttr,
	resolveSettings,
	sanitizeUserSettings,
	tuneOf,
} = await import("../src/core/index.ts");
const { parseAppearanceSettingsBody } = await import("../src/server/settings-body.ts");
const { readThemeBoot, writeSettingsRecord } = await import("../src/server/index.ts");
const { resolveAppearance } = await import("../components/settings/appearance.tsx");

describe("glass panels: pure attribute + validated delta", () => {
	it("glassPanelAttr: absent/invalid → on, explicit true → on, explicit false → off", () => {
		assert.equal(FACTORY_SETTINGS.appearance.glassPanels, true);
		assert.equal(glassPanelAttr(undefined), "on");
		assert.equal(glassPanelAttr({}), "on");
		assert.equal(glassPanelAttr({ glassPanels: true }), "on");
		assert.equal(glassPanelAttr({ glassPanels: false }), "off");
		// A hand-edited record that somehow skipped the sanitizer still falls back on.
		assert.equal(glassPanelAttr({ glassPanels: "false" as never }), "on");
		// Both resolution paths agree with the pure helper, including old records.
		for (const appearance of [undefined, {}, { glassEffects: true }]) {
			assert.equal(resolveAppearance(appearance).glassPanels, true);
			assert.equal(resolveSettings({ version: 1, appearance }).appearance.glassPanels, true);
			assert.equal(glassPanelAttr(appearance), "on");
		}
		assert.equal(resolveSettings({ version: 1, appearance: { glassPanels: false } }).appearance.glassPanels, false);
	});

	it("sanitizeUserSettings round-trips false and drops a non-boolean", () => {
		const off = sanitizeUserSettings({ version: 1, appearance: { glassPanels: false } });
		assert.deepEqual(off?.appearance, { glassPanels: false });
		assert.equal(glassPanelAttr(off?.appearance), "off");
		const on = sanitizeUserSettings({ version: 1, appearance: { glassPanels: true } });
		assert.deepEqual(on?.appearance, { glassPanels: true });
		for (const bad of ["false", "true", 1, 0, null, [], {}]) {
			const out = sanitizeUserSettings({ version: 1, appearance: { glassPanels: bad } });
			assert.deepEqual(out?.appearance, {}, JSON.stringify(bad));
			assert.equal(glassPanelAttr(out?.appearance), "on");
		}
	});

	it("the appearance PUT parser accepts booleans and rejects a string", () => {
		for (const value of [true, false]) {
			assert.deepEqual(parseAppearanceSettingsBody({ glassPanels: value }), { ok: true, settings: { glassPanels: value } });
		}
		for (const bad of ["false", "true", 1, 0, null]) {
			const parsed = parseAppearanceSettingsBody({ glassPanels: bad });
			assert.equal(parsed.ok, false, JSON.stringify(bad));
			if (!parsed.ok) assert.equal(parsed.error, "glassPanels must be a boolean");
		}
		// The parser composes with its siblings; a rejected value never reaches a write.
		assert.deepEqual(parseAppearanceSettingsBody({ theme: "midnight", glassPanels: false, glassEffects: true }), {
			ok: true, settings: { theme: "midnight", glassPanels: false, glassEffects: true },
		});
	});
});

/** The <html> the real layout renders from a boot: the two attributes are
 *  derived from independent sources (glassPanels vs glassEffects). */
function bootHtml(): string {
	const boot = readThemeBoot();
	const tune = effectiveTune(boot.theme, boot.appearance?.glassEffects);
	return renderToStaticMarkup(
		<html data-glass={boot.glassAttr} data-theme-glass={tune.glass ? "1" : "0"}>
			<body />
		</html>,
	);
}
const attr = (markup: string, name: string): string | null =>
	parseHTML(markup).document.documentElement.getAttribute(name);

describe("first paint reads the record server-side", () => {
	it("is on for an empty or old record, off after a saved false", () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		let boot = readThemeBoot();
		assert.equal(boot.glassAttr, "on");
		assert.equal(attr(bootHtml(), "data-glass"), "on");

		// An old record has no glassPanels key at all — it keeps today's look.
		writeSettingsRecord({ version: 1, appearance: { theme: "midnight" } });
		boot = readThemeBoot();
		assert.equal(boot.appearance?.glassPanels, undefined);
		assert.equal(boot.glassAttr, "on");
		assert.equal(attr(bootHtml(), "data-glass"), "on");

		writeSettingsRecord({ appearance: { glassPanels: false } });
		boot = readThemeBoot();
		assert.equal(boot.glassAttr, "off");
		const markup = bootHtml();
		assert.equal(attr(markup, "data-glass"), "off");
		assert.equal(attr(markup, "data-theme-glass"), "0", "a default/old theme stays solid on theme glass");
	});

	it("an invalid saved value resolves on, not off", () => {
		fs.writeFileSync(path.join(TMP_DATA, "settings.json"), JSON.stringify({ version: 1, appearance: { glassPanels: "false" } }));
		const boot = readThemeBoot();
		assert.equal(boot.appearance?.glassPanels, undefined, "the sanitizer drops the junk");
		assert.equal(boot.glassAttr, "on");
		assert.equal(attr(bootHtml(), "data-glass"), "on");
	});

	it("data-theme-glass still tracks glassEffects, independent of glassPanels", () => {
		writeSettingsRecord({ appearance: { theme: "midnight", glassEffects: true, glassPanels: false } });
		const boot = readThemeBoot();
		const tune = effectiveTune(boot.theme, boot.appearance?.glassEffects);
		assert.equal(tune.glass, true, "midnight's own tune is glassy when effects are on");
		assert.equal(boot.glassAttr, "off", "panels are independently off");
		const markup = bootHtml();
		assert.equal(attr(markup, "data-glass"), "off");
		assert.equal(attr(markup, "data-theme-glass"), "1");
	});
});

describe("the legacy glassEffects contract is unchanged", () => {
	it("effectiveTune ignores glassPanels; only glassEffects toggles scene/glass", () => {
		const theme = BUILTIN_THEMES.find((t) => t.id === "midnight")!;
		const own = tuneOf(theme);
		assert.equal(own.glass, true);
		for (const effects of [true, false, undefined] as const) {
			const expected = effects === true ? own : { ...own, scene: "none" as const, glass: false };
			assert.deepEqual(effectiveTune(theme, effects), expected);
			for (const panels of [true, false, undefined] as const) {
				assert.deepEqual(effectiveTune(theme, effects), expected, `glassPanels=${panels} must not matter`);
			}
		}
		// The default theme's tone is equally unaffected by the new field.
		assert.deepEqual(effectiveTune(DEFAULT_THEME, false), tuneOf(DEFAULT_THEME));
		assert.equal(effectiveTune(DEFAULT_THEME, false).glass, false);
	});
});

describe("no stylesheet reads the old data-glass 1/0 values", () => {
	it("globals.css was retargeted; Today's off CSS was left intact", () => {
		const globals = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		assert.doesNotMatch(globals, /data-glass="[01]"/);
		assert.match(globals, /html\[data-theme-glass="1"\] \[data-lh-glass\]/);
		assert.match(globals, /html\[data-theme-glass="1"\]\[data-scene="none"\] body/);
		assert.match(globals, /data-theme-glass is "0" otherwise/);
		for (const file of ["today.module.css", "widget-rail.module.css"]) {
			const css = fs.readFileSync(new URL(`../components/today/${file}`, import.meta.url), "utf8");
			assert.match(css, /html\[data-glass="off"\]/, file);
		}
	});
});

describe("live changes", () => {
	it("the provider flips only data-glass when glassPanels changes", async () => {
		const { createRoot } = await import("react-dom/client");
		const { AppearanceProvider, useAppearance } = await import("../components/settings/appearance.tsx");
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = globalThis as Record<string, unknown>;
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async () => ({ ok: true, json: async () => ({ themes: [DEFAULT_THEME] }) }),
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const theme = BUILTIN_THEMES.find((t) => t.id === "midnight")!;
		const initial = { theme: "midnight", glassEffects: true, glassPanels: true };
		const effectsOff = { ...initial, glassPanels: false, glassEffects: false };
		function Harness({ next }: { next: typeof initial }) {
			const { onAppearanceChange } = useAppearance();
			return (
				<>
					<button data-testid="flip-panels" onClick={() => onAppearanceChange(next)}>flip</button>
					<button data-testid="flip-effects" onClick={() => onAppearanceChange(effectsOff)}>effects</button>
				</>
			);
		}
		const attrs = () => {
			const root = document.documentElement;
			return {
				glass: root.getAttribute("data-glass"),
				theme: root.getAttribute("data-theme"),
				scene: root.getAttribute("data-scene"),
				themeGlass: root.getAttribute("data-theme-glass"),
			};
		};
		const root = createRoot(document.getElementById("root")!);
		try {
			await act(async () => root.render(
				<AppearanceProvider initialAppearance={initial} initialTheme={theme}>
					<Harness next={{ ...initial, glassPanels: false }} />
				</AppearanceProvider>,
			));
			const before = attrs();
			assert.deepEqual(before, { glass: "on", theme: "midnight", scene: "dust", themeGlass: "1" });
			await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="flip-panels"]')!.click());
			assert.equal(attrs().glass, "off");
			assert.deepEqual({ ...attrs(), glass: before.glass }, before, "no other root attribute moved");

			// The reverse direction: changing glassEffects updates theme glass
			// and the scene but leaves the independently stored panels value alone.
			await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="flip-effects"]')!.click());
			const afterEffects = attrs();
			assert.equal(afterEffects.glass, "off", "glassEffects must not touch data-glass");
			assert.equal(afterEffects.scene, "none");
			assert.equal(afterEffects.themeGlass, "0");
			assert.equal(afterEffects.theme, "midnight");
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete globals[key];
			}
		}
	});
});
