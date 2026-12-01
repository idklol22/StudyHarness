import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("window-controls inset", () => {
	it("css defines the win32 inset var and gutter rule", () => {
		const css = read("app/globals.css");
		assert.match(css, /\[data-lh-platform="win32"\][^{]*\{\s*--lh-wco-right:/);
		assert.match(css, /\.lh-electron \.lh-wco-gutter \{\s*padding-right: calc\(0\.75rem \+ var\(--lh-wco-right/);
	});
	for (const [file, needle] of [
		["components/study-space/study-space.tsx", "<header className={`lh-wco-gutter h-11"],
		["components/today/today-screen.tsx", 'data-testid="today-header"\n\t\t\t\tclassName="lh-wco-gutter'],
		["components/study/subjects-overview.tsx", '<header className="lh-wco-gutter flex h-[60px]'],
		["components/home.tsx", "lh-wco-gutter pointer-events-none"],
	] as const) {
		it(`${file} header reserves the inset`, () => {
			const src = read(file).replace(/\r\n/g, "\n");
			assert.ok(src.includes(needle));
			const { document } = parseHTML(`<header class="${needle.match(/lh-wco-gutter/)![0]}"></header>`);
			assert.ok(document.querySelector("header.lh-wco-gutter"));
		});
	}
});
