/**
 * 01-T169 verification: serve the static export with CA's rewrite rule and
 * check that every main page is a real prerendered shell with route-specific
 * content — not an empty Suspense fallback — with no server data baked in.
 * Run with: npx tsx scripts/verify-static.mts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import {
	STATIC_CONTENT_MARKERS,
	STATIC_FORBIDDEN_MARKERS,
	exportedHtmlFor,
	isRscRequest,
} from "../src/static-routes.ts";
import { staticFileFor } from "./static-file.ts";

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
	// CA policy: RSC/prefetch requests get the SAME static document. There is
	// no flight payload to synthesize; redirects are full document replaces.
	isRscRequest(request.url ?? "/", request.headers as Record<string, string>);
	const file = staticFileFor(out, url.pathname);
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

async function getHtml(path: string, headers?: Record<string, string>): Promise<string> {
	const response = await fetch(`${base}${path}`, { headers });
	const html = await response.text();
	assert.equal(response.status, 200, `${path} returned ${response.status}`);
	assert.match(html, /<html[\s>]/, `${path} is not an HTML document`);
	assert.match(html, /data-theme=/, `${path} is missing the prerendered shell`);
	for (const forbidden of STATIC_FORBIDDEN_MARKERS) {
		assert.equal(html.includes(forbidden), false, `${path} baked in ${forbidden}`);
	}
	return html;
}

try {
	for (const page of pages) {
		const html = await getHtml(page);
		const file = exportedHtmlFor(page);
		const markers = STATIC_CONTENT_MARKERS[file];
		assert.ok(markers, `no content markers declared for ${file}`);
		for (const marker of markers!) {
			assert.ok(html.includes(marker), `${page} is missing prerendered content ${marker}`);
		}
		console.log(`ok  ${page.padEnd(38)} ${file}  (${markers!.length} content markers)`);
	}
	// RSC/prefetch traffic must receive the same document (fix 5).
	for (const rscPath of ["/settings?_rsc=abc", "/?_rsc=1"]) {
		const html = await getHtml(rscPath);
		for (const marker of STATIC_CONTENT_MARKERS[exportedHtmlFor(rscPath)] ?? []) {
			assert.ok(html.includes(marker), `${rscPath} lost its shell under RSC prefetch`);
		}
	}
	const headerResponse = await getHtml("/settings", { RSC: "1" });
	assert.ok(headerResponse.includes("settings-route-shell"), "RSC header lost the settings shell");
	console.log(`\n${pages.length} pages served from out/ with real content and the static rewrite rule.`);
} finally {
	server.close();
}
