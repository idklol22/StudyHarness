"use strict";

const path = require("node:path");
const { APP_ORIGIN } = require("../app-origin.cjs");
// Generated from CB's src/static-routes.ts — the single rewrite contract.
// Do NOT hand-copy its regexes here: /chat/new is a real page and the
// reader route must win over the topic route, both encoded in that module.
const {
	DYNAMIC_ROUTES,
	isRscRequest: contractIsRscRequest,
	rewriteToExportedHtml: contractRewrite,
	rscExportFor: contractRscExportFor,
	rewriteRscPayload: contractRewriteRscPayload,
} = require("./static-routes.gen.cjs");

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
	".pdf": "application/pdf",
	".mp3": "audio/mpeg",
	".mp4": "video/mp4",
	".webm": "video/webm",
};

/** Decode and validate a URL pathname before it is joined to the export dir.
 *  Both raw and decoded forms are checked: `%2e%2e`, `%5c` and doubled
 *  encodings must not smuggle a traversal past the literal `..` check. */
function safeStaticPath(pathname, outDir) {
	if (typeof pathname !== "string" || !pathname.startsWith("/")) return undefined;
	let decoded = pathname;
	try {
		for (let i = 0; i < 3; i++) {
			const next = decodeURIComponent(decoded);
			if (next === decoded) break;
			decoded = next;
		}
	} catch { return undefined; }
	if (decoded.includes("\0") || decoded.includes("\\") || decoded.includes("?")) return undefined;
	if (decoded.split("/").some((segment) => segment === ".." || segment === ".")) return undefined;
	const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "").replace(/\/+$/, "");
	const resolved = path.resolve(outDir, relative);
	const root = path.resolve(outDir);
	if (resolved !== root && !resolved.startsWith(root + path.sep)) return undefined;
	return resolved;
}

function rewriteStaticPath(pathname) {
	const clean = String(pathname).split("?")[0].split("#")[0];
	// null means a fixed page (including /chat/new) or an unknown path:
	// serve its own index.html if it exists, otherwise 404.
	return contractRewrite(clean) ?? (clean === "/" ? "/index.html" : clean.replace(/\/$/, "") + "/index.html");
}

/** The real page URL behind a router payload request — used to fill the
 *  exported `_` placeholders with the ids from the address bar. */
function rscPathname(pathname, isRsc) {
	if (!isRsc) return String(pathname).split("?")[0].split("#")[0];
	return contractRscExportFor(pathname).pathname;
}

/** The exported payload file for an RSC URL (dynamic ids → the `_` export). */
function rscExportFor(pathname) {
	return contractRscExportFor(pathname);
}

function rewriteRscPayload(payload, pathname) {
	return contractRewriteRscPayload(payload, pathname);
}

function isRscRequest(request) {
	return contractIsRscRequest(request.url, Object.fromEntries(request.headers.entries()));
}

/** A router payload request is either explicitly marked (`?_rsc` / `RSC: 1`)
 *  or asks for a known Next export payload path. Real `.txt` assets such as
 *  fonts/OFL.txt are NOT treated as flight payloads. */
function isRscPayloadRequest(request, url) {
	return isRscRequest(request)
		|| url.pathname === "/index.txt"
		|| url.pathname.endsWith("/index.txt")
		|| /\/__next\.[^/]*\.txt$/.test(url.pathname);
}

function mimeType(file) {
	return MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Fingerprinted JS/CSS/fonts are immutable; HTML and data files revalidate. */
function cacheControl(file) {
	const name = path.basename(file);
	if (/[-.][A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(name) && /\/(?:_next|assets)\//.test(file.replace(/\\/g, "/"))) {
		return "public, max-age=31536000, immutable";
	}
	if (/\.(js|mjs|css|woff2?|ttf|otf)$/.test(name)) return "public, max-age=3600";
	return "no-cache";
}

module.exports = {
	APP_ORIGIN, DYNAMIC_ROUTES, safeStaticPath, rewriteStaticPath, rscPathname,
	rscExportFor, rewriteRscPayload, isRscRequest, isRscPayloadRequest, mimeType, cacheControl,
};
