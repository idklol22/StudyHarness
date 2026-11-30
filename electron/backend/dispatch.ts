import { apiRequestRefusal, desktopAPIAuthorized } from "../../src/server/desktop-access.ts";
import { APP_ORIGIN, isAppOrigin, isSameOrigin } from "../app-origin.cjs";
import { withShimContext } from "./next-shims.ts";
import { matchRoute } from "./router.ts";
import { routes, type ApiRoute } from "./routes.gen.ts";

export { APP_ORIGIN, isAppOrigin };
export const DESKTOP_HEADER = "x-learnharness-desktop";

export interface DispatchOptions {
	env?: Record<string, string | undefined>;
	routes?: readonly ApiRoute[];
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
	if (suppliedOrigin && suppliedOrigin !== "null" && !isSameOrigin(suppliedOrigin, appOrigin)) {
		return json({ error: "Desktop API access requires the trusted LearnHarness window." }, 403, { "Cache-Control": "no-store" });
	}
	// Chromium sends `Origin: null` for requests from the app's opaque origin.
	// The serialised origin carries no trust there — the capability header is
	// the gate. desktopAPIAuthorized uses a length-checked timingSafeEqual.
	if (suppliedOrigin === "null" && !desktopAPIAuthorized(request.headers, env)) {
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
	// Handlers that import `next/headers` read (and write Set-Cookie through)
	// this shim. The context is request-scoped (AsyncLocalStorage), so a
	// concurrent handler can never see another request's headers or lose its
	// own context when a sibling finishes.
	const shim = withShimContext(request.headers, () => handler(request, { params: Promise.resolve(match.params) }));
	try {
		const result = await shim.result;
		const response = result instanceof Response
			? result
			: result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
		for (const [name, value] of shim.response.headers) {
			if (name.toLowerCase() === "set-cookie") response.headers.append(name, value);
		}
		return response;
	} catch (error) {
		// Log the message only — never a stack (or the error object) in the body.
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[backend] ${method} ${pathname}: ${message}`);
		return json({ error: "Internal Server Error" }, 500);
	}
}
