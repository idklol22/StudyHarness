import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** Browser-only mode: `next dev` / `next start` without the desktop shell's
 * per-launch secret. */
export function browserOnlyMode(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_DESKTOP_SERVER !== "1" && !env.LH_DESKTOP_API_SECRET;
}

/** Per-launch desktop HTTP capability. This is not an OS-user malware
 * boundary and is not an OAuth credential. Browser-only mode is checked by
 * browserAPIRefusal instead. */
export function desktopAPIAuthorized(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): boolean {
	const expected = env.LH_DESKTOP_API_SECRET;
	if (browserOnlyMode(env)) return true;
	if (!expected || expected.length < 64) return false;
	const supplied = headers.get("x-learnharness-desktop");
	if (!supplied) return false;
	const actual = Buffer.from(supplied);
	const wanted = Buffer.from(expected);
	return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Same-origin browser controls, not user authentication. Web/dev deliberately
 * retains the existing shared-server/API-key trust model. Never trust forwarded
 * origins or add CORS grants here. A public deployment needs its own access gate. */
export function subscriptionRequestOrigin(request: Request): string | undefined {
	try {
		const url = new URL(request.url);
		const host = request.headers.get("host") ?? url.host;
		const addressed = new URL(`${url.protocol}//${host}`);
		// The packaged app serves its UI and API from app://lh; WHATWG origin is "null" for it.
		if (addressed.protocol === "app:" && addressed.host === "lh" && !addressed.username && !addressed.password && addressed.pathname === "/" && !addressed.search && !addressed.hash) return "app://lh";
		if (!["http:", "https:"].includes(addressed.protocol) || addressed.username || addressed.password || addressed.pathname !== "/" || addressed.search || addressed.hash) return;
		return addressed.origin;
	} catch { return; }
}

/** DNS rebinding needs an attacker-owned DNS name, so localhost names and IP
 * literals are always safe. Any other name must be listed in LH_ALLOWED_HOSTS
 * (comma-separated, case-insensitive, port ignored). */
export function browserHostAllowed(host: string | null, env: Record<string, string | undefined> = process.env): boolean {
	if (!host) return false;
	let hostname: string;
	try {
		hostname = new URL(`http://${host}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	if (isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return true;
	const allowed = (env.LH_ALLOWED_HOSTS ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
	return allowed.includes(hostname);
}

/** The only desktop-mode API request an OS browser can make: a top-level
 *  navigation to the one-use sign-in action, which cannot carry the capability
 *  header. Shape-check only — the route itself owns id validity (one-use,
 *  expiring, origin-bound) and refuses a forged or consumed id. Nothing here
 *  grants access to any other /api route. */
export function oneUseBrowserNavigationAllowed(request: Request): boolean {
	if (request.method.toUpperCase() !== "GET") return false;
	let path: string;
	let id: string | null;
	try {
		const url = new URL(request.url);
		path = url.pathname;
		id = url.searchParams.get("id");
	} catch { return false; }
	if (path !== "/api/subscriptions/browser" || !id || !/^[0-9a-f-]{36}$/.test(id)) return false;
	if (request.headers.get("sec-fetch-mode") !== "navigate" || request.headers.get("sec-fetch-dest") !== "document") return false;
	const site = request.headers.get("sec-fetch-site");
	return site === null || site === "none" || site === "same-origin";
}

/** Shared by Proxy and the streamed document route that deliberately bypasses
 * Proxy's truncated body clone. Check before any route-specific work. */
export function apiRequestRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (plannerRequestAllowed(request)) return;
	if (browserOnlyMode(env)) return browserAPIRefusal(request, env);
	if (oneUseBrowserNavigationAllowed(request)) return;
	if (!desktopAPIAuthorized(request.headers, env)) return "Desktop API access requires the trusted LearnHarness window.";
}

/** The local Planner app (another port on this machine) may call ONLY the
 * Planner endpoints (`/api/planner/*`): subject list and note hand-off. The
 * Host must still be a local name, and the Origin must be a loopback origin. */
export function plannerRequestAllowed(request: Request): boolean {
	let path: string;
	try { path = new URL(request.url).pathname; } catch { return false; }
	if (!path.startsWith("/api/planner/")) return false;
	const origin = request.headers.get("origin");
	if (!origin || !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) return false;
	return browserHostAllowed(request.headers.get("host") ?? new URL(request.url).host, {});
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Browser-only API gate: a Host check against DNS rebinding and a
 * cross-site check on writes. Writes without Origin or Sec-Fetch-Site come
 * from non-browser clients and are allowed. Returns the refusal, if any. */
export function browserAPIRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (!browserHostAllowed(request.headers.get("host") ?? new URL(request.url).host, env)) {
		return "This host name is not allowed. Use localhost or an IP address, or add the name to LH_ALLOWED_HOSTS.";
	}
	if (READ_METHODS.has(request.method.toUpperCase())) return;
	const site = request.headers.get("sec-fetch-site");
	const origin = request.headers.get("origin");
	if ((site !== null && site !== "same-origin") || (origin !== null && origin !== subscriptionRequestOrigin(request))) {
		return "Cross-site requests to the LearnHarness API are not allowed.";
	}
}
