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
import { staticFileFor, staticRscPayloadFor } from "./static-file.ts";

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
	// CA policy: RSC/prefetch requests get the exported flight payload, never
	// the document — serving HTML here forces Next into an MPA fallback.
	if (isRscRequest(request.url ?? "/", request.headers as Record<string, string>)) {
		const payload = staticRscPayloadFor(out, url.pathname);
		if (payload !== null) {
			response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
			response.end(payload);
			return;
		}
	}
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
	// T176: RSC/prefetch traffic must receive a flight payload, not the
	// document. HTML here is precisely what forced the MPA fallback.
	async function getRsc(path: string, headers?: Record<string, string>): Promise<string> {
		const response = await fetch(`${base}${path}`, { headers });
		const text = await response.text();
		assert.equal(response.status, 200, `${path} returned ${response.status}`);
		assert.match(response.headers.get("content-type") ?? "", /^text\/plain/, `${path} is not a flight payload`);
		assert.doesNotMatch(text, /<html[\s>]/i, `${path} returned an HTML document (MPA fallback)`);
		assert.match(text, /\$Sreact\.fragment|I\[/, `${path} is not a flight payload`);
		return text;
	}
	for (const rscPath of ["/settings?_rsc=abc", "/?_rsc=1", "/subjects?_rsc=abc", "/subjects/index.txt?_rsc=abc"]) {
		await getRsc(rscPath);
	}
	await getRsc("/settings", { RSC: "1" });
	// Dynamic payloads are exported with `_` params: the protocol fills them
	// from the real pathname so the router commits the real route.
	const subject = await getRsc("/subjects/phys-ics/index.txt?_rsc=abc");
	assert.match(subject, /"c":\["","subjects","phys-ics",""\]/, "subject canonical path");
	assert.match(subject, /"k":"phys-ics"/, "subject param cache key");
	const reader = await getRsc("/subjects/phys-ics/read/ch-01/index.txt?_rsc=abc");
	assert.match(reader, /"c":\["","subjects","phys-ics","read","ch-01",""\]/, "reader canonical path");
	console.log(`\n${pages.length} pages served from out/ with real content and the static rewrite rule.`);
} finally {
	server.close();
}
