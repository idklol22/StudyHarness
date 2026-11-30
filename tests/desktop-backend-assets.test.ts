/** The utility process's cwd, config.ROOT and the copied payload must agree. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const read = (relative: string) => fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("in-process backend runtime roots", () => {
	it("chdirs to dist/, where the bundle's import.meta.url anchors config.ROOT", () => {
		const host = read("../electron/backend/host.cjs");
		assert.match(host, /process\.chdir\(path\.join\(__dirname, "dist"\)\)/);
		assert.doesNotMatch(host, /process\.chdir\(__dirname\)/);
	});

	it("copies every cwd-relative runtime asset, including the image workers", () => {
		const build = read("../scripts/build-backend.mjs");
		assert.match(build, /"src\/agent\/image-processing"/);
		for (const worker of [
			"resize-worker.mjs", "learner-image-worker.mjs", "resize-core.mjs",
			"photon.mjs", "mime.mjs", "convert.mjs", "exif-orientation.mjs",
		]) {
			assert.ok(fs.existsSync(fileURLToPath(new URL(`../src/agent/image-processing/${worker}`, import.meta.url))), worker);
		}
		for (const sanity of ["resize-worker.mjs", "learner-image-worker.mjs", "photon.mjs"]) {
			assert.match(build, new RegExp(sanity.replace(".", "\\.")), `build sanity check for ${sanity}`);
		}
		for (const asset of ["scripts/plugin-loader.cjs", "src/agent/system-prompt.md", "src/agent/prompts", "src/agent/skills"]) {
			assert.match(build, new RegExp(asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		}
	});

	it("resolves the subscription SDK from backend/dist/node_modules", () => {
		const main = read("../electron/main.cjs");
		assert.match(main, /loadSubscriptionSDK\(path\.join\(backendDir\(\), "dist"\)\)/);
	});
});
