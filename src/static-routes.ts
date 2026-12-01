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

/**
 * 01-T169 review fix 6 — the HTML each exported route MUST contain. Both
 * scripts/verify-static.mts and the regression test assert these, so a build
 * that ships empty Suspense shells again fails loudly. No build-machine data
 * may appear: every value here is a fixed, public content marker.
 */
export const STATIC_CONTENT_MARKERS: Readonly<Record<string, readonly string[]>> = {
	"/index.html": ["data-testid=\"today-header\"", "Search, or ask about your material", "data-testid=\"today-tasks-slot\""],
	"/subjects/index.html": ["data-testid=\"subjects-overview\""],
	"/subjects/_/index.html": ["data-testid=\"subject-route-shell\""],
	"/subjects/_/_/index.html": ["data-testid=\"topic-route-shell\""],
	"/subjects/_/read/_/index.html": ["data-testid=\"reader-route-shell\""],
	"/workspace/index.html": ["data-testid=\"workflow-name\""],
	"/settings/index.html": ["data-testid=\"settings-route-shell\""],
	"/chat/new/index.html": ["New session"],
	"/tiles/index.html": ["data-testid=\"tiles-route-shell\""],
	"/chat/_/index.html": ["data-testid=\"chat-route-shell\""],
	"/plugins/_/_/index.html": ["data-testid=\"plugin-route-shell\""],
	"/study-notes/print/index.html": ["data-testid=\"print-route-shell\""],
};

/** No server-rendered dependency or build-machine data may be baked into an
 * exported page: no server data path, no persisted snapshot envelope. */
export const STATIC_FORBIDDEN_MARKERS = ["data/settings.json", '"savedAt":'] as const;

/**
 * 01-T176 — contract for Next's RSC/prefetch traffic on app://. A static
 * export ships a prerendered flight payload alongside every HTML page; CA
 * serves THAT file (never the HTML) so the router commits a soft navigation
 * instead of falling back to a full document load. Redirect routes still use
 * window.location.replace and therefore never need a payload.
 */
export const STATIC_RSC_POLICY = {
	/** What CA must do with a `?_rsc=` query or `RSC: 1` request. */
	strategy: "serve-rsc-payload",
	queryMarker: "_rsc",
	headerMarker: "rsc",
	headerValue: "1",
	redirectsUseFullNavigation: true,
} as const;

/** Pure helper CA can use to classify a request under the policy above. */
export function isRscRequest(
	requestUrl: string,
	headers: Readonly<Record<string, string>> = {},
): boolean {
	const query = requestUrl.split("?")[1]?.split("#")[0] ?? "";
	const fromQuery = new URLSearchParams(query).has(STATIC_RSC_POLICY.queryMarker);
	const fromHeader = Object.entries(headers).some(([name, value]) =>
		name.toLowerCase() === STATIC_RSC_POLICY.headerMarker && String(value).includes(STATIC_RSC_POLICY.headerValue),
	);
	return fromQuery || fromHeader;
}

/** Find the dynamic template a real pathname belongs to (fixed pages → null). */
export function dynamicTemplateFor(pathname: string): string | null {
	const path = normalizePathname(pathname);
	for (const route of DYNAMIC_ROUTES) {
		if (new RegExp(route.pattern).test(path)) return route.template;
	}
	return null;
}

export interface RscExportRequest {
	/** Real page pathname (no `.txt`, no `__next.*` segment) whose ids fill the payload. */
	pathname: string;
	/** The prerendered payload file inside out/, with a leading slash. */
	file: string;
}

/**
 * Next's router appends `index.txt` to a trailing-slash URL and `.txt`
 * otherwise, and its segment prefetches ask for `__next.<segment>.txt` files.
 * Map any such URL to the payload the static export actually wrote. The page
 * portion goes through the SAME dynamic rewrite as HTML: a real id resolves
 * to the exported `_` placeholder directory.
 */
export function rscExportFor(requestPathname: string): RscExportRequest {
	const path = normalizePathname(requestPathname);
	let base = path;
	let suffix: string | null = null;
	if (base.endsWith("/index.txt")) {
		base = base.slice(0, -"/index.txt".length);
		suffix = "index.txt";
	} else if (base.endsWith(".txt")) {
		base = base.slice(0, -".txt".length);
	}
	const parts = base.split("/").filter(Boolean);
	const nextIndex = parts.findIndex((part) => part.startsWith("__next."));
	if (nextIndex >= 0) {
		// A per-segment prefetch: everything from `__next.` on is part of the
		// payload filename (it may itself contain slashes in the export).
		// Next requests `__next.a.b.__PAGE__.txt` but exports it as
		// `__next.a/b/__PAGE__.txt` (only the first segment keeps the dot).
		const tokens = parts.slice(nextIndex).join("/").split(".");
		const flat = tokens.length <= 2 || (tokens[1] ?? "").startsWith("_");
		suffix = `${flat ? tokens.join(".") : `${tokens[0]}.${tokens[1]}/${tokens.slice(2).join("/")}`}.txt`;
		parts.length = nextIndex;
	} else if (suffix === null) {
		// `<route>.txt` (or a plain RSC request): with trailingSlash the export
		// keeps that payload at `<route>/index.txt`.
		suffix = "index.txt";
	}
	const pagePathname = `/${parts.join("/")}`;
	const html = exportedHtmlFor(pagePathname);
	const exportDir = html.replace(/\/index\.html$/, "");
	return { pathname: pagePathname, file: `${exportDir}/${suffix}` };
}

/**
 * Fill the baked `_` placeholders in a prerendered flight payload with the
 * real ids from the requested pathname. A dynamic export is built ONCE with
 * `generateStaticParams` sentinels, so both the dynamic param cache keys
 * (`"k":"_"`) and the canonical router path (`"c":[...]`) would otherwise
 * commit a `/subjects/_` route on soft navigation.
 */
export function rewriteRscPayload(payload: string, pathname: string): string {
	const template = dynamicTemplateFor(pathname);
	if (!template) return payload;
	const ids = routeIdsFromPathname(pathname, template);
	if (!ids) return payload;
	const withIds = payload.replace(
		/("n"\s*:\s*"([^"]+)"\s*,\s*"t"\s*:\s*"d"\s*,\s*"k"\s*:\s*)"_"/g,
		(whole, prefix: string, name: string) => {
			const id = ids[name];
			return id === undefined ? whole : `${prefix}${JSON.stringify(id)}`;
		},
	);
	const segments = template.split("/").filter(Boolean).map((segment) => {
		const param = /^\[([^\]]+)\]$/.exec(segment);
		return param ? ids[param[1]!] ?? STATIC_PLACEHOLDER : segment;
	});
	const canonical = JSON.stringify(["", ...segments, ""]);
	return withIds.replace(/("c"\s*:\s*)\[([^\]]*)\]/g, (_whole, prefix: string) => `${prefix}${canonical}`);
}
