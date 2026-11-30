import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { exportedHtmlFor } from "../src/static-routes.ts";

const require = createRequire(import.meta.url);
const files = require("../electron/backend/static-files.cjs") as {
	APP_ORIGIN: string;
	safeStaticPath: (pathname: string, outDir: string) => string | undefined;
	rewriteStaticPath: (pathname: string) => string;
	rscPathname: (pathname: string, isRsc: boolean) => string;
	mimeType: (file: string) => string;
	cacheControl: (file: string) => string;
};
const protocol = require("../electron/backend/app-protocol.cjs") as {
	APP_ORIGIN: string;
	configureStaticDir: (directory: string) => void;
	serveFile: (request: Request, url: URL) => Response;
};

describe("app:// static file serving", () => {
	it("serves real files with correct MIME types and a cache header for hashed assets", async () => {
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protocol-"));
		try {
			fs.mkdirSync(path.join(out, "_next", "static", "chunks"), { recursive: true });
			fs.writeFileSync(path.join(out, "index.html"), "<html>home</html>");
			fs.writeFileSync(path.join(out, "_next", "static", "chunks", "main-abc12345.js"), "console.log(1)");
			fs.writeFileSync(path.join(out, "app.css"), "body{}");
			protocol.configureStaticDir(out);
			for (const [route, type] of [["/", "text/html"], ["/_next/static/chunks/main-abc12345.js", "text/javascript"], ["/app.css", "text/css"]] as const) {
				const response = protocol.serveFile(new Request(`app://lh${route}`), new URL(`app://lh${route}`));
				assert.equal(response.status, 200, route);
				assert.ok(response.headers.get("content-type")!.startsWith(type), route);
				assert.ok(await response.text(), route);
			}
			const hashed = protocol.serveFile(new Request("app://lh/_next/static/chunks/main-abc12345.js"), new URL("app://lh/_next/static/chunks/main-abc12345.js"));
			assert.match(hashed.headers.get("cache-control")!, /immutable/);
			const html = protocol.serveFile(new Request("app://lh/"), new URL("app://lh/"));
			assert.equal(html.headers.get("cache-control"), "no-cache");
			assert.equal(html.headers.get("x-content-type-Options"), "nosniff");
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	});

	it("blocks literal, encoded and doubled path traversal", () => {
		const out = path.resolve("out");
		for (const pathname of [
			"/../secret.txt",
			"/%2e%2e/secret.txt",
			"/a/%2e%2e/%2e%2e/secret.txt",
			"/%252e%252e/secret.txt",
			"/a\\..\\secret.txt",
			"/a/%5csecret.txt",
			"/%00/secret.txt",
		]) {
			assert.equal(files.safeStaticPath(pathname, out), undefined, pathname);
		}
		assert.equal(files.safeStaticPath("/_next/static/app.js", out), path.join(out, "_next", "static", "app.js"));
	});

	it("rewrites unknown dynamic paths to the exported placeholder HTML", () => {
		assert.equal(files.rewriteStaticPath("/subjects/abc123"), "/subjects/_/index.html");
		assert.equal(files.rewriteStaticPath("/chat/abc123"), "/chat/_/index.html");
		assert.equal(files.rewriteStaticPath("/subjects/s1/read/m2"), "/subjects/_/read/_/index.html");
		assert.equal(files.rewriteStaticPath("/subjects/s1/t2"), "/subjects/_/_/index.html");
		assert.equal(files.rewriteStaticPath("/plugins/p1/view1"), "/plugins/_/_/index.html");
		assert.equal(files.rewriteStaticPath("/settings"), "/settings/index.html");
	});

	it("falls back to the matching placeholder page for an unknown route", async () => {
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protocol-rewrite-"));
		try {
			fs.mkdirSync(path.join(out, "subjects", "_"), { recursive: true });
			fs.writeFileSync(path.join(out, "subjects", "_", "index.html"), "<html>subject</html>");
			protocol.configureStaticDir(out);
			const url = new URL("app://lh/subjects/some-id");
			const response = protocol.serveFile(new Request(url), url);
			assert.equal(response.status, 200);
			assert.equal(await response.text(), "<html>subject</html>");
			const missing = protocol.serveFile(new Request("app://lh/nope"), new URL("app://lh/nope"));
			assert.equal(missing.status, 404);
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	});

	it("serves all 12 CB-verified page URLs from the contract's exported HTML", async () => {
		// The same URLs scripts/verify-static.mts checks against a real out/.
		const pages = [
			"/", "/subjects", "/subjects/physics", "/workspace", "/settings", "/chat/new",
			"/subjects/physics/thermo", "/subjects/physics/read/ch-01", "/chat/chat-42",
			"/plugins/cards/board", "/tiles", "/study-notes/print",
		];
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protocol-contract-"));
		try {
			for (const page of pages) {
				const file = path.join(out, exportedHtmlFor(page).replace(/^\//, ""));
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, `<html data-page="${page}"><body data-theme="dark"></body></html>`);
			}
			protocol.configureStaticDir(out);
			for (const page of pages) {
				const url = new URL(`app://lh${page}`);
				const response = protocol.serveFile(new Request(url), url);
				assert.equal(response.status, 200, page);
				assert.match(response.headers.get("content-type")!, /^text\/html/, page);
				assert.equal(await response.text(), `<html data-page="${page}"><body data-theme="dark"></body></html>`, page);
			}
			// /chat/new is a real exported page, never a chat-id placeholder.
			assert.equal(files.rewriteStaticPath("/chat/new"), "/chat/new/index.html");
			assert.equal(files.rewriteStaticPath("/chat/chat-42"), "/chat/_/index.html");
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	});

	it("serves RSC prefetch requests the page HTML instead of a 404", async () => {
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protocol-rsc-"));
		try {
			fs.writeFileSync(path.join(out, "index.html"), "<html>home</html>");
			fs.mkdirSync(path.join(out, "workspace"), { recursive: true });
			fs.writeFileSync(path.join(out, "workspace", "index.html"), "<html>workspace</html>");
			fs.mkdirSync(path.join(out, "subjects"), { recursive: true });
			fs.writeFileSync(path.join(out, "subjects", "index.html"), "<html>subjects</html>");
			fs.mkdirSync(path.join(out, "subjects", "_"), { recursive: true });
			fs.writeFileSync(path.join(out, "subjects", "_", "index.html"), "<html>subject</html>");
			fs.mkdirSync(path.join(out, "subjects", "_", "read", "_"), { recursive: true });
			fs.writeFileSync(path.join(out, "subjects", "_", "read", "_", "index.html"), "<html>reader</html>");
			protocol.configureStaticDir(out);
			// Next 16 appends index.txt / .txt to the ROUTER URL — these are the
			// exact URLs the packaged app requests on real link clicks.
			for (const [request, expected] of [
				[new Request("app://lh/workspace/__next.workspace.__PAGE__.txt?_rsc=0G8KOUA82-VMLnLf"), "<html>workspace</html>"],
				[new Request("app://lh/workspace/__next.workspace.__PAGE__.txt", { headers: { rsc: "1" } }), "<html>workspace</html>"],
				[new Request("app://lh/workspace?_rsc=0G8KOUA82-VMLnLf"), "<html>workspace</html>"],
				[new Request("app://lh/subjects/s1/read/m2/__next._tree.txt?_rsc=p9ySY8xwDudK8zIz"), "<html>reader</html>"],
				[new Request("app://lh/subjects/index.txt?_rsc=abc123"), "<html>subjects</html>"],
				[new Request("app://lh/subjects/s1/index.txt?_rsc=abc123"), "<html>subject</html>"],
				[new Request("app://lh/workspace.txt?_rsc=abc123"), "<html>workspace</html>"],
				[new Request("app://lh/index.txt?_rsc=abc123"), "<html>home</html>"],
				[new Request("app://lh/subjects/s1/read/m2/index.txt", { headers: { RSC: "1" } }), "<html>reader</html>"],
			] as Array<[Request, string]>) {
				const response = protocol.serveFile(request, new URL(request.url));
				assert.equal(response.status, 200, request.url);
				assert.match(response.headers.get("content-type")!, /^text\/html/);
				assert.equal(await response.text(), expected, request.url);
			}
			assert.equal(files.rscPathname("/subjects/a/__next.subjects.__PAGE__.txt", true), "/subjects/a");
			assert.equal(files.rscPathname("/subjects/a/read/b/__next._tree.txt", true), "/subjects/a/read/b");
			assert.equal(files.rscPathname("/subjects/index.txt", true), "/subjects");
			assert.equal(files.rscPathname("/subjects/a/index.txt", true), "/subjects/a");
			assert.equal(files.rscPathname("/subjects/a/read/b/index.txt", true), "/subjects/a/read/b");
			assert.equal(files.rscPathname("/workspace.txt", true), "/workspace");
			assert.equal(files.rscPathname("/index.txt", true), "/");
			assert.equal(files.rscPathname("/workspace", false), "/workspace");
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	});

	it("serves a real favicon.ico from the export (no e2e exemption)", async () => {
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protocol-favicon-"));
		try {
			const icon = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 22, 0, 0, 0]);
			fs.writeFileSync(path.join(out, "favicon.ico"), icon);
			protocol.configureStaticDir(out);
			const url = new URL("app://lh/favicon.ico");
			const response = protocol.serveFile(new Request(url), url);
			assert.equal(response.status, 200);
			assert.match(response.headers.get("content-type")!, /^image\/x-icon/);
			assert.deepEqual(Buffer.from(await response.arrayBuffer()), icon);
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	});

	it("uses the exact app origin constant", () => {
		assert.equal(files.APP_ORIGIN, "app://lh");
		assert.equal(protocol.APP_ORIGIN, "app://lh");
	});
});
