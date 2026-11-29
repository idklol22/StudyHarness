/**
 * CSS-module classes are resolved at runtime: a typo returns `undefined` and
 * silently renders `class="undefined"` (or drops the styling entirely) with no
 * type-check error. This pins every `styles.*` reference in the study-space
 * components to a class that actually exists in the module it imports.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const studySpaceDir = path.join(root, "components", "study-space");

function componentFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		return entry.isDirectory() ? componentFiles(full) : full.endsWith(".tsx") ? [full] : [];
	});
}

const definedClasses = (cssPath: string): Set<string> =>
	new Set(Array.from(readFileSync(cssPath, "utf8").matchAll(/\.([A-Za-z_][\w-]*)/g), (match) => match[1]!));

it("every CSS-module class used by a study-space component is defined", () => {
	const missing: string[] = [];
	for (const file of componentFiles(studySpaceDir)) {
		const source = readFileSync(file, "utf8");
		// Map this file's import aliases to their own stylesheet: note-tile.tsx
		// imports note-tile.module.css as `styles`, while the shell imports both.
		const imports = new Map<string, Set<string>>();
		for (const match of source.matchAll(/import\s+(\w+)\s+from\s+["']([^"']+\.module\.css)["']/g)) {
			const cssPath = path.resolve(path.dirname(file), match[2]!);
			const classes = definedClasses(cssPath);
			imports.set(match[1]!, classes);
		}
		for (const [alias, classes] of imports) {
			for (const usage of source.matchAll(new RegExp(`\\b${alias}\\.([A-Za-z_][\\w]*)`, "g"))) {
				if (!classes.has(usage[1]!)) missing.push(`${path.relative(root, file)}: ${alias}.${usage[1]}`);
			}
		}
	}
	assert.deepEqual(missing, []);
});
