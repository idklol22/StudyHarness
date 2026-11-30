import { apiRequestRefusal } from "../../src/server/desktop-access.ts";
import { matchRoute } from "./router.ts";
import { routes, type ApiRoute } from "./routes.gen.ts";

export const APP_ORIGIN = "app://lh";
export const DESKTOP_HEADER = "x-learnharness-desktop";

export interface DispatchOptions {
	env?: Record<string, string | undefined>;
	routes?: readonly ApiRoute[];
}

/** WHATWG URL reports `origin === "null"` for non-special schemes, so the
 *  app scheme must be compared by protocol + host instead. */
export function isAppOrigin(url: URL, appOrigin = APP_ORIGIN): boolean {
	try {
		const expected = new URL(appOrigin);
		return url.protocol === expected.protocol && url.host === expected.host && !url.username && !url.password;
	} catch { return false; }
}

function refusal(request: Request, env: Record<string, string | undefined>, appOrigin: string): Response | undefined {
	let url: URL;
	try { url = new URL(request.url); } catch { return json({ error: "Not Found" }, 404); }
	if (!url.pathname.startsWith("/api")) return undefined;

	// The capability is honoured ONLY for the app's own origin. Other origins
	// (including an externally launched server) keep the browser-only policy,
	// with LH_DESKTOP_* stripped so a stray copied header grants nothing.
	if (!isAppOrigin(url, appOrigin)) {
		const browserEnv = { ...env, LH_DESKTOP_SERVER: undefined, LH_DESKTOP_API_SECRET: undefined };
		const reason = apiRequestRefusal(request, browserEnv);
		return reason ? json({ error: reason }, 403, { "Cache-Control": "no-store" }) : undefined;
	}
	const suppliedOrigin = request.headers.get("origin");
	if (suppliedOrigin && suppliedOrigin !== appOrigin) {
		return json({ error: "Desktop API access requires the trusted LearnHarness window." }, 403, { "Cache-Control": "no-store" });
	}
	const reason = apiRequestRefusal(request, env);
	return reason ? json({ error: reason }, 403, { "Cache-Control": "no-store" }) : undefined;
}

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } });
}

/** The single entry point for `app://lh/api/*` requests, running in the
 *  utility process. It is deliberately framework-free: web Request in, web
 *  Response out, with Next's `{ params: Promise<…> }` context rebuilt here. */
export async function dispatch(request: Request, options: DispatchOptions = {}): Promise<Response> {
	const env = options.env ?? process.env;
	const appOrigin = env.LH_APP_ORIGIN ?? APP_ORIGIN;
	const denied = refusal(request, env, appOrigin);
	if (denied) return denied;

	let pathname: string;
	try { pathname = new URL(request.url).pathname; } catch { return json({ error: "Not Found" }, 404); }
	const match = matchRoute(pathname, options.routes ?? routes);
	if (!match) return json({ error: "Not Found" }, 404);

	const method = request.method.toUpperCase();
	const allowed = match.route.methods.filter((name) => typeof match.route.handler[name] === "function");
	const handler = match.route.handler[method];
	if (!handler) {
		return json({ error: "Method Not Allowed" }, 405, { Allow: allowed.join(", ") });
	}
	try {
		const result = await handler(request, { params: Promise.resolve(match.params) });
		if (result instanceof Response) return result;
		if (result === undefined) return new Response(null, { status: 204 });
		return Response.json(result);
	} catch (error) {
		// Log the message only — never a stack (or the error object) in the body.
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[backend] ${method} ${pathname}: ${message}`);
		return json({ error: "Internal Server Error" }, 500);
	}
}
