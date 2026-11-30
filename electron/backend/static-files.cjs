"use strict";

const path = require("node:path");

const APP_ORIGIN = "app://lh";

/** CB's static export uses `_` as the placeholder segment for a dynamic page.
 *  Most specific first — a material id must not be mistaken for a topic id. */
const PAGE_REWRITES = [
	[/^\/subjects\/[^/]+\/read\/[^/]+\/?$/, "/subjects/_/read/_/index.html"],
	[/^\/subjects\/[^/]+\/[^/]+\/?$/, "/subjects/_/_/index.html"],
	[/^\/subjects\/[^/]+\/?$/, "/subjects/_/index.html"],
	[/^\/chat\/[^/]+\/?$/, "/chat/_/index.html"],
	[/^\/plugins\/[^/]+\/[^/]+\/?$/, "/plugins/_/_/index.html"],
];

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
	for (const [pattern, target] of PAGE_REWRITES) if (pattern.test(clean)) return target;
	return clean.replace(/\/$/, "") + "/index.html";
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

module.exports = { APP_ORIGIN, PAGE_REWRITES, safeStaticPath, rewriteStaticPath, mimeType, cacheControl };
