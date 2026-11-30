import { routes, type ApiRoute } from "./routes.gen.ts";

export interface RouteMatch {
	route: ApiRoute;
	params: Record<string, string | string[]>;
}

type Segment =
	| { kind: "static"; value: string }
	| { kind: "dynamic"; name: string }
	| { kind: "catchall"; name: string }
	| { kind: "optional"; name: string };

const compiled = new WeakMap<ApiRoute, Segment[]>();

function segmentsOf(route: ApiRoute): Segment[] {
	const cached = compiled.get(route);
	if (cached) return cached;
	const segments: Segment[] = route.pattern.split("/").filter(Boolean).map((segment) => {
		if (segment.startsWith("[[...") && segment.endsWith("]]")) return { kind: "optional", name: segment.slice(5, -2) };
		if (segment.startsWith("[...") && segment.endsWith("]")) return { kind: "catchall", name: segment.slice(4, -1) };
		if (segment.startsWith("[") && segment.endsWith("]")) return { kind: "dynamic", name: segment.slice(1, -1) };
		return { kind: "static", value: segment };
	});
	compiled.set(route, segments);
	return segments;
}

/** Next's routing order: literal segments beat dynamic ones, which beat a
 *  catch-all. Ties go to the longer pattern, then the lexical path — both
 *  deterministic, so adding a route can never reorder an existing match. */
function score(segments: Segment[]): number {
	return segments.reduce((total, segment) =>
		total + (segment.kind === "static" ? 8 : segment.kind === "dynamic" ? 4 : 1), 0);
}

function decode(value: string): string | undefined {
	try { return decodeURIComponent(value); } catch { return undefined; }
}

function tryMatch(segments: Segment[], parts: string[]): Record<string, string | string[]> | undefined {
	const params: Record<string, string | string[]> = {};
	let cursor = 0;
	for (const segment of segments) {
		if (segment.kind === "catchall" || segment.kind === "optional") {
			// `[...x]` needs at least one segment; only `[[...x]]` may be empty.
			if (segment.kind === "catchall" && cursor >= parts.length) return undefined;
			const rest: string[] = [];
			while (cursor < parts.length) {
				const value = decode(parts[cursor++]!);
				if (value === undefined) return undefined;
				rest.push(value);
			}
			params[segment.name] = rest;
			return params;
		}
		if (cursor >= parts.length) return undefined;
		const raw = parts[cursor++]!;
		if (segment.kind === "static") {
			if (raw !== segment.value) return undefined;
			continue;
		}
		const value = decode(raw);
		if (value === undefined) return undefined;
		params[segment.name] = value;
	}
	return cursor === parts.length ? params : undefined;
}

/** Match a URL pathname against the generated route table. `params` is
 *  already decoded; the dispatcher wraps it in a Promise for Next-style
 *  route contexts. */
export function matchRoute(pathname: string, table: readonly ApiRoute[] = routes): RouteMatch | undefined {
	const parts = pathname.split("/").filter(Boolean);
	let best: RouteMatch | undefined;
	let bestScore = -1;
	for (const route of table) {
		const segments = segmentsOf(route);
		const params = tryMatch(segments, parts);
		if (!params) continue;
		const candidate = score(segments) * 1000 + segments.length;
		if (candidate > bestScore || (candidate === bestScore && best && route.pattern < best.route.pattern)) {
			best = { route, params };
			bestScore = candidate;
		}
	}
	return best;
}
