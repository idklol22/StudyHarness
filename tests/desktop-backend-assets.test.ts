/** The utility process's cwd, config.ROOT and the copied payload must agree. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundledPdfjsRoot } from "../src/server/pdf-pages.ts";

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

	it("ships pdfjs's fake worker and fonts so packaged PDF uploads work", () => {
		const build = read("../scripts/build-backend.mjs");
		assert.match(build, /pdf\.worker\.mjs/);
		assert.match(build, /standard_fonts/);
		assert.match(read("../src/server/pdf-pages.ts"), /GlobalWorkerOptions\.workerSrc/);
		assert.match(build, /src\/agent\/pdf-render\/render-worker\.mjs/);
		assert.match(read("../scripts/gate-desktop-payload.mjs"), /pdf-render\/render-worker\.mjs/);
		const dist = fileURLToPath(new URL("../electron/backend/dist/", import.meta.url));
		if (fs.existsSync(path.join(dist, "dispatch.mjs"))) {
			assert.ok(fs.existsSync(path.join(dist, "src", "agent", "pdf-render", "render-worker.mjs")), "built render worker is next to the bundle");
			assert.ok(fs.existsSync(path.join(dist, "pdfjs", "pdf.worker.mjs")), "built worker is next to the bundle");
			assert.ok(fs.statSync(path.join(dist, "pdfjs", "standard_fonts")).isDirectory(), "built fonts are next to the bundle");
		}
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdfjs-"));
		try {
			assert.equal(bundledPdfjsRoot(home), null);
			fs.mkdirSync(path.join(home, "pdfjs", "standard_fonts"), { recursive: true });
			fs.writeFileSync(path.join(home, "pdfjs", "pdf.worker.mjs"), "");
			assert.equal(bundledPdfjsRoot(home), path.join(home, "pdfjs"));
		} finally { fs.rmSync(home, { recursive: true, force: true }); }
	});

	it("resolves the subscription SDK from backend/dist/node_modules", () => {
		const main = read("../electron/main.cjs");
		assert.match(main, /loadSubscriptionSDK\(path\.join\(backendDir\(\), "dist"\)\)/);
	});
});

describe("in-process backend host entry", () => {
	it("requires every node builtin it uses (a missing fs crashed the packaged backend on start)", () => {
		const host = read("../electron/backend/host.cjs");
		assert.match(host, /const fs = require\("node:fs"\)/);
	});

	it("is booted by the smoke gate, so a crash on start fails the build", () => {
		const smoke = read("../scripts/smoke-server.mjs");
		assert.match(smoke, /verifyHostBoots\(\)/);
		assert.match(smoke, /host\.cjs/);
	});
});
