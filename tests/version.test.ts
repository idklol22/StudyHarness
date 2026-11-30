import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatVersion, isPrerelease } from "../lib/version";

test("formatVersion", () => {
	assert.equal(formatVersion("1.0.0-beta.1"), "1.0 Beta 1");
	assert.equal(formatVersion("1.0.0"), "1.0");
	assert.equal(formatVersion("1.2.3"), "1.2.3");
});

test("allowPrerelease only for prerelease versions", () => {
	assert.equal(isPrerelease("1.0.0-beta.1"), true);
	assert.equal(isPrerelease("1.0.0"), false);
});

test("package, tauri and native crate versions agree", () => {
	const root = process.cwd();
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
	const tauri = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
	assert.equal(tauri, pkg);
	for (const d of readdirSync(join(root, "native"), { withFileTypes: true })) {
		const f = join(root, "native", d.name, "Cargo.toml");
		if (!d.isDirectory() || !existsSync(f)) continue;
		const m = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(f, "utf8"));
		assert.equal(m?.[1], pkg, `${d.name} version`);
	}
});
