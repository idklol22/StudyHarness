/** 01-T169 — source guard: with the static flag set, no page/layout may
 * import server-only modules or opt into dynamic server rendering. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP = path.join(ROOT, "app");

function sourceFiles(directory: string): string[] {
	const found: string[] = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) found.push(...sourceFiles(full));
		else if (/\.(ts|tsx)$/.test(entry.name)) found.push(full);
	}
	return found;
}

describe("static export source guard", () => {
	it("no page shell blanks its subtree or reads search params on the server", () => {
		process.env.LH_STATIC_EXPORT = "1";
		const shells = sourceFiles(APP);
		for (const file of shells) {
			const source = fs.readFileSync(file, "utf8");
			assert.equal(/<Suspense[^>]*fallback=\{null\}/.test(source), false, `${path.relative(ROOT, file)} blanks the prerendered shell`);
			assert.equal(/useSearchParams\(/.test(source), false, `${path.relative(ROOT, file)} uses useSearchParams`);
		}
		const screens = fs.readFileSync(path.join(ROOT, "components/static/screens.tsx"), "utf8");
		assert.equal(/useSearchParams\(/.test(screens), false, "the client screens must read window.location.search");
	});

	it("no app page or layout imports fs, node:* or src/server/*", () => {
		process.env.LH_STATIC_EXPORT = "1";
		const shells = sourceFiles(APP).filter((file) => /(?:^|[\\/])(?:page|layout)(?:\.[a-z]+)?\.(?:ts|tsx)$/.test(file));
		assert.ok(shells.length >= 10, "expected the app shells to be scanned");
		const forbidden = /from\s*["'][^"']*(?:src\/server|node:)[^"']*["']|from\s*["']fs["']|require\s*\(\s*["'][^"']*(?:src\/server|node:|fs)["']\s*\)/;
		for (const file of shells) {
			const source = fs.readFileSync(file, "utf8");
			assert.equal(forbidden.test(source), false, `${path.relative(ROOT, file)} imports a server-only module`);
			assert.equal(/export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/.test(source), false, `${path.relative(ROOT, file)} is force-dynamic`);
		}
	});

	it("every dynamic segment's static variant exports a single placeholder param", () => {
		const dynamicPages = [
			["subjects/[subjectId]/page.static.tsx", "generateStaticParams"],
			["subjects/[subjectId]/[topicId]/page.static.tsx", "generateStaticParams"],
			["subjects/[subjectId]/read/[materialId]/page.static.tsx", "generateStaticParams"],
			["chat/[id]/page.static.tsx", "generateStaticParams"],
			["plugins/[pluginId]/[viewId]/page.static.tsx", "generateStaticParams"],
		] as const;
		for (const [relative, marker] of dynamicPages) {
			const source = fs.readFileSync(path.join(APP, relative), "utf8");
			assert.ok(source.includes(marker), `${relative} must export ${marker}`);
			assert.ok(source.includes("dynamicParams = false"), `${relative} must disallow unlisted params`);
			assert.equal(/await\s+params/.test(source), false, `${relative} awaits server params`);
		}
	});
});
