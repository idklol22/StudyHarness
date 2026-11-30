/**
 * 01-T169 verification: serve the static export with CA's rewrite rule and
 * check that every main page comes back as prerendered HTML, with no server.
 * Run with: npx tsx scripts/verify-static.mts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { exportedHtmlFor } from "../src/static-routes.ts";

const out = join(process.cwd(), "out");
assert.ok(existsSync(join(out, "index.html")), "run npm run build:static first");

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};

const server = createServer((request, response) => {
	const url = new URL(request.url ?? "/", "http://localhost");
	const requested = exportedHtmlFor(url.pathname);
	const relative = normalize(requested).replace(/^(\.\.[\\/])+/, "").replace(/^[\\/]+/, "");
	const file = join(out, relative);
	if (!existsSync(file) || !statSync(file).isFile()) {
		response.writeHead(404, { "Content-Type": "text/plain" });
		response.end("not found");
		return;
	}
	response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
	createReadStream(file).pipe(response);
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;

const pages = [
	"/",
	"/subjects",
	"/subjects/physics",
	"/workspace",
	"/settings",
	"/chat/new",
	"/subjects/physics/thermo",
	"/subjects/physics/read/ch-01",
	"/chat/chat-42",
	"/plugins/cards/board",
	"/tiles",
	"/study-notes/print",
];

try {
	for (const page of pages) {
		const response = await fetch(`${base}${page}`);
		const html = await response.text();
		assert.equal(response.status, 200, `${page} returned ${response.status}`);
		assert.match(html, /<html[\s>]/, `${page} is not an HTML document`);
		assert.match(html, /data-theme=/, `${page} is missing the prerendered shell`);
		// No server-rendered dependency: the built HTML must not carry the
		// build machine's data record or a server-only module reference.
		assert.equal(html.includes("data/settings.json"), false, `${page} baked a server data path`);
		console.log(`ok  ${page.padEnd(38)} ${exportedHtmlFor(page)}`);
	}
	console.log(`\n${pages.length} pages served from out/ with the static rewrite rule.`);
} finally {
	server.close();
}
