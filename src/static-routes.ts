/**
 * 01-T169 — the contract between lane CB (static renderer) and lane CA
 * (app:// protocol + in-process backend).
 *
 * Every page is prerendered once with a single placeholder param (`_`). At
 * runtime the protocol handler rewrites a real URL to that prerendered HTML;
 * the client then reads the real ids from the address bar with usePathname().
 * This module is plain data + pure functions so CA can import it directly,
 * and so the rewrite rules can be tested without a server.
 */

export const STATIC_PLACEHOLDER = "_" as const;

export interface DynamicRouteSpec {
	/** The real URL template as written in Link hrefs / router.push. */
	template: string;
	/** Param names in path order — also the regex capture order. */
	params: readonly string[];
	/** HTML file inside out/, relative to the export root. */
	html: string;
	/** Regex source with one capture group per param. */
	pattern: string;
}

/** Most specific first: `/subjects/<id>/read/<material>` must win over
 * `/subjects/<id>/<topic>`, otherwise `read` would be mistaken for a topic. */
export const DYNAMIC_ROUTES: readonly DynamicRouteSpec[] = [
	{
		template: "/subjects/[subjectId]/read/[materialId]",
		params: ["subjectId", "materialId"],
		html: "subjects/_/read/_/index.html",
		pattern: "^/subjects/([^/]+)/read/([^/]+)/?$",
	},
	{
		template: "/subjects/[subjectId]/[topicId]",
		params: ["subjectId", "topicId"],
		html: "subjects/_/_/index.html",
		pattern: "^/subjects/([^/]+)/([^/]+)/?$",
	},
	{
		template: "/subjects/[subjectId]",
		params: ["subjectId"],
		html: "subjects/_/index.html",
		pattern: "^/subjects/([^/]+)/?$",
	},
	{
		// `new` is a real page with its own prerendered HTML, never a chat id.
		template: "/chat/[id]",
		params: ["id"],
		html: "chat/_/index.html",
		pattern: "^/chat/(?!new/?$)([^/]+)/?$",
	},
	{
		template: "/plugins/[pluginId]/[viewId]",
		params: ["pluginId", "viewId"],
		html: "plugins/_/_/index.html",
		pattern: "^/plugins/([^/]+)/([^/]+)/?$",
	},
];

/** Routes with a fixed exported HTML file — never rewritten. */
export const STATIC_PAGES = [
	"/",
	"/chat/new",
	"/settings",
	"/study-notes/print",
	"/subjects",
	"/tiles",
	"/workspace",
] as const;

/** Strip query/hash and normalise a leading slash. */
export function normalizePathname(pathname: string): string {
	const path = pathname.split(/[?#]/, 1)[0] ?? "/";
	return path.startsWith("/") ? path : `/${path}`;
}

/**
 * THE rewrite rule CA applies: a real pathname → the exported HTML file.
 * Returns null for fixed pages and unmatched paths (serve them directly).
 */
export function rewriteToExportedHtml(pathname: string): string | null {
	const path = normalizePathname(pathname);
	if ((STATIC_PAGES as readonly string[]).includes(path.replace(/\/$/, "") || "/")) return null;
	for (const route of DYNAMIC_ROUTES) {
		if (new RegExp(route.pattern).test(path)) return `/${route.html}`;
	}
	return null;
}

/** Every pathname → its HTML file, including fixed pages. */
export function exportedHtmlFor(pathname: string): string {
	const path = normalizePathname(pathname);
	return rewriteToExportedHtml(path) ?? (path === "/" ? "/index.html" : `${path.replace(/\/+$/, "")}/index.html`);
}

/** Find one route spec by its template. */
export function dynamicRoute(template: string): DynamicRouteSpec | undefined {
	return DYNAMIC_ROUTES.find((route) => route.template === template);
}

/**
 * Read real ids from a pathname — the client counterpart of the rewrite.
 * The baked `_` is not an id: a placeholder URL yields null so no component
 * ever renders against the build-time sentinel.
 */
export function routeIdsFromPathname(pathname: string, template: string): Record<string, string> | null {
	const route = dynamicRoute(template);
	if (!route) return null;
	const match = new RegExp(route.pattern).exec(normalizePathname(pathname));
	if (!match) return null;
	const ids: Record<string, string> = {};
	for (const [index, name] of route.params.entries()) {
		const raw = match[index + 1];
		if (!raw) return null;
		let value = raw;
		try { value = decodeURIComponent(raw); } catch { /* keep the encoded segment */ }
		if (value === STATIC_PLACEHOLDER) return null;
		ids[name] = value;
	}
	return ids;
}

/** generateStaticParams payloads, shared by every dynamic page file. */
export const subjectParams = () => [{ subjectId: STATIC_PLACEHOLDER }];
export const topicParams = () => [{ subjectId: STATIC_PLACEHOLDER, topicId: STATIC_PLACEHOLDER }];
export const materialParams = () => [{ subjectId: STATIC_PLACEHOLDER, materialId: STATIC_PLACEHOLDER }];
export const chatParams = () => [{ id: STATIC_PLACEHOLDER }];
export const pluginParams = () => [{ pluginId: STATIC_PLACEHOLDER, viewId: STATIC_PLACEHOLDER }];
