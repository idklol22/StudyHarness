/** T167 — the motion tokens are one set, and every new animation degrades. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	MOTION_DURATIONS, MOTION_EASINGS, motionAttribute, resolveMotionPolicy,
} from "../lib/motion.ts";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const motionStart = css.indexOf("T167 — one motion system");
// Other lanes append their own sections after ours; pin the slice to the
// motion block so a later `height:` rule cannot be mistaken for ours.
const motionEnd = css.indexOf("/* Visited routes stay mounted", motionStart);
const t167 = css.slice(motionStart, motionEnd === -1 ? undefined : motionEnd);

describe("motion tokens", () => {
	it("declares fast/base/slow = 120/200/320ms exactly once", () => {
		assert.deepEqual(MOTION_DURATIONS, { fast: "120ms", base: "200ms", slow: "320ms" });
		for (const [name, value] of Object.entries(MOTION_DURATIONS)) {
			assert.match(t167, new RegExp(`--lh-duration-${name}:\\s*${value}`));
			assert.equal(t167.split(`--lh-duration-${name}:`).length - 1, 1, `${name} is declared once`);
		}
	});

	it("declares the three easings (standard, emphasised-out, spring-like)", () => {
		assert.deepEqual(Object.keys(MOTION_EASINGS), ["standard", "emphasizedOut", "spring"]);
		for (const [name, value] of Object.entries(MOTION_EASINGS)) {
			assert.ok(t167.includes(`--lh-ease-${name === "emphasizedOut" ? "emphasized-out" : name}:`));
			assert.ok(t167.includes(value), `${name} easing value is present`);
		}
	});

	it("the shared keyframes animate only opacity and transform", () => {
		const keyframes = [...t167.matchAll(/@keyframes (lh-[\w-]+)\s*\{([\s\S]*?)\n\}/g)];
		assert.ok(keyframes.length >= 5, "fade in/out, surface in/out, toast in/out");
		for (const [, name, rawBody] of keyframes) {
			const body = rawBody ?? "";
			for (const match of body.matchAll(/([\w-]+)\s*:/g)) {
				const property = match[1]!;
				if (property === "from" || property === "to" || property === "0%" || property === "50%" || property === "100%") continue;
				assert.ok(["opacity", "transform"].includes(property), `${name} animates ${property}`);
			}
		}
		for (const [, name, body] of keyframes) {
			for (const forbidden of ["width", "height", "top", "left", "box-shadow", "filter", "background-position"]) {
				assert.doesNotMatch(body ?? "", new RegExp(`(?:^|[;{]\\s*)${forbidden}\\s*:`), `${name} never animates ${forbidden}`);
			}
		}
	});
});

describe("motion policy (pure)", () => {
	it("full motion uses the token durations and the full surface animation", () => {
		const policy = resolveMotionPolicy({ reducedMotion: false });
		assert.equal(policy.reduced, false);
		assert.deepEqual(policy.durations, MOTION_DURATIONS);
		assert.deepEqual(policy.easings, MOTION_EASINGS);
		assert.equal(policy.surfaceAnimation, "full");
		assert.equal(motionAttribute(policy), "full");
	});

	it("OS reduced motion collapses every duration to 0ms and fades", () => {
		const policy = resolveMotionPolicy({ reducedMotion: true });
		assert.equal(policy.reduced, true);
		assert.deepEqual(policy.durations, { fast: "0ms", base: "0ms", slow: "0ms" });
		assert.equal(policy.surfaceAnimation, "fade");
		assert.equal(motionAttribute(policy), "reduced");
	});

	it("the app's own animations-off policy collapses identically", () => {
		const policy = resolveMotionPolicy({ animationsEnabled: false });
		assert.equal(policy.reduced, true);
		assert.deepEqual(policy.durations, { fast: "0ms", base: "0ms", slow: "0ms" });
		assert.equal(policy.surfaceAnimation, "fade");
	});

	it("EACH animated selector has both a media reduced variant and an attribute variant", () => {
		const media = t167.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const attribute = t167.slice(t167.indexOf(':root[data-lh-motion="reduced"]'));
		assert.ok(media.length > 0 && attribute.length > 0, "both reduced gates exist");
		for (const selector of [
			".lh-motion-surface", ".lh-motion-toast", ".lh-pressable", ".lh-hover-ease",
			".lh-row-list", "[data-lh-menu] button", ".settings-dialog-pop button",
			".setup-dialog button", "::view-transition-old(root)",
		]) {
			assert.ok(media.includes(selector), `media gate covers ${selector}`);
			assert.ok(attribute.includes(selector), `attribute gate covers ${selector}`);
		}
		assert.match(media, /\.lh-motion-surface[^{]*\{[^}]*animation:\s*lh-fade-in 0ms linear both/s);
		assert.match(attribute, /:root\[data-lh-motion="reduced"\] \.lh-motion-surface[^{]*\{[^}]*animation:\s*lh-fade-in 0ms linear both/s);
	});

	it("a reduced closing toast fades OUT under both gates; dialog/menu exit rules are gone", () => {
		const media = t167.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const attribute = t167.slice(t167.indexOf(':root[data-lh-motion="reduced"]'));
		assert.match(media, /\.lh-motion-toast\[data-state="closed"\]\s*\{[^}]*animation:\s*lh-fade-out 0ms linear both/s);
		assert.match(attribute, /\.lh-motion-toast\[data-state="closed"\]\s*\{[^}]*animation:\s*lh-fade-out 0ms linear both/s);
		assert.match(t167, /\.lh-motion-toast\[data-state="closed"\]\s*\{[^}]*animation:\s*lh-toast-out var\(--lh-duration-fast\)/s);
		// SettingsDialog/HostDialog/MenuShell unmount immediately; these rules
		// could never fire, so no dead exit CSS or fast-exit claim remains.
		assert.doesNotMatch(t167, /\.lh-motion-surface\[data-state="closed"\]|\.settings-dialog-pop\[data-state="closed"\]|lh-surface-out/);
	});

	it("press feedback is transform-based, snaps on :active and covers menu/dialog buttons", () => {
		assert.match(t167, /\.lh-pressable:active[^{]*\{[^}]*transform:\s*scale\(0\.97\)[^}]*transition-duration:\s*0ms/s);
		for (const selector of ["[data-lh-menu] button:active", ".settings-dialog-pop button:active", ".setup-dialog button:active"]) {
			assert.match(t167, new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^{]*\\{[^}]*transform:\\s*scale\\(0\\.97\\)[^}]*transition-duration:\\s*0ms`, "s"), `${selector} presses`);
		}
		assert.match(t167, /:root\[data-lh-motion="reduced"\] \.lh-pressable:active[^{]*\{[^}]*transform:\s*none/s);
	});

	it("hover easing uses the fast token for colors only, never box-shadow", () => {
		assert.match(t167, /\.lh-hover-ease\s*\{[^}]*background-color var\(--lh-duration-fast\)[^}]*color var\(--lh-duration-fast\)[^}]*border-color var\(--lh-duration-fast\)/s);
		assert.doesNotMatch(t167, /\.lh-hover-ease\s*\{[^}]*box-shadow/s);
		for (const file of [
			"components/ui/button.tsx", "components/ui/input.tsx", "components/ui/textarea.tsx",
			"components/settings/settings-dialog.tsx", "components/setup-dialog.tsx",
		]) {
			assert.match(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), /lh-hover-ease/, `${file} eases hover/focus`);
		}
	});

	it("row list height animates through grid rows, never a height property", () => {
		assert.match(t167, /\.lh-row-list\s*\{[^}]*grid-template-rows:\s*1fr[^}]*transition:\s*grid-template-rows/s);
		const rowRule = t167.match(/\.lh-row-list\s*\{([^}]*)\}/)?.[1] ?? "";
		assert.doesNotMatch(rowRule, /(?:^|[;{]\s*)height\s*:/);
	});
});
