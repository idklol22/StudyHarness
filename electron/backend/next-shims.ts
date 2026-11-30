/**
 * Web-standard stand-ins for the handful of `next/server` and `next/headers`
 * helpers a route handler might reach for. None of the 74 current handlers
 * imports them, but the bundler aliases those specifiers here so a handler
 * keeps running unchanged outside Next.
 */
import { AsyncLocalStorage } from "node:async_hooks";

class CookieJar {
	private readonly headers: Headers;
	private readonly response?: Response;
	constructor(headers: Headers, response?: Response) {
		this.headers = headers;
		this.response = response;
	}
	private read(): Map<string, string> {
		const jar = new Map<string, string>();
		for (const part of (this.headers.get("cookie") ?? "").split(";")) {
			const index = part.indexOf("=");
			if (index < 1) continue;
			const raw = part.slice(index + 1).trim();
			// One malformed escape must not fail the whole request (the router
			// and static rewrite both treat bad escape sequences as "no match").
			let value = raw;
			try { value = decodeURIComponent(raw); } catch { /* keep the raw value */ }
			jar.set(part.slice(0, index).trim(), value);
		}
		return jar;
	}
	get(name: string) {
		const value = this.read().get(name);
		return value === undefined ? undefined : { name, value };
	}
	getAll(name?: string) {
		const all = [...this.read()].map(([key, value]) => ({ name: key, value }));
		return name === undefined ? all : all.filter((cookie) => cookie.name === name);
	}
	has(name: string) { return this.read().has(name); }
	/** A write is a RESPONSE Set-Cookie, never a mutation of the request's
	 *  Cookie header (which would forge the next handler's input). A jar with
	 *  no response — e.g. request.cookies on NextRequest — is read-only. */
	set(name: string, value: string) {
		this.response?.headers.append("set-cookie", `${name}=${encodeURIComponent(value)}; Path=/`);
		return this;
	}
	delete(name: string) {
		this.response?.headers.append("set-cookie", `${name}=; Path=/; Max-Age=0`);
		return this.read().delete(name);
	}
	clear() {
		for (const { name } of this.getAll()) this.delete(name);
		return this;
	}
}

function withCookies<T extends Response>(response: T): T {
	Object.defineProperty(response, "cookies", {
		value: new CookieJar(new Headers(), response), enumerable: false,
	});
	return response;
}

export class NextRequest extends Request {
	readonly nextUrl: URL;
	readonly cookies: CookieJar;
	constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input, init);
		this.nextUrl = new URL(this.url);
		this.cookies = new CookieJar(this.headers);
	}
}

export const NextResponse = {
	json(body: unknown, init?: ResponseInit) { return withCookies(Response.json(body, init)); },
	redirect(url: string | URL, init?: ResponseInit) {
		return withCookies(new Response(null, { ...init, status: init?.status ?? 307, headers: { ...Object.fromEntries(init?.headers ? new Headers(init.headers) : []), Location: String(url) } }));
	},
	rewrite(url: string | URL, init?: ResponseInit) {
		return withCookies(new Response(null, { ...init, headers: { ...Object.fromEntries(init?.headers ? new Headers(init.headers) : []), "x-middleware-rewrite": String(url) } }));
	},
	next(init?: { headers?: HeadersInit }) {
		const response = new Response(null, { status: 200 });
		if (init?.headers) for (const [name, value] of new Headers(init.headers)) response.headers.set(name, value);
		response.headers.set("x-middleware-next", "1");
		return withCookies(response);
	},
};

interface ShimContext { headers: Headers; response: Response }
/** Request-scoped state: the dispatcher handles many Requests concurrently, so
 *  a module-level "current headers" binding would let handler A read handler
 *  B's headers after an await — and B's finally would clear A's context. */
const storage = new AsyncLocalStorage<ShimContext>();

/** Bind the active request for exactly one handler call. `response` collects
 *  Set-Cookie writes; the caller merges them into the handler's Response. The
 *  context ends with `run`, so no explicit detach is needed and a sibling
 *  dispatch can never overwrite another's headers. */
export function withShimContext<T>(headers: Headers, run: () => T | Promise<T>): { response: Response; result: Promise<T> } {
	const context: ShimContext = { headers: new Headers(headers), response: new Response(null) };
	return { response: context.response, result: Promise.resolve().then(() => storage.run(context, run)) };
}
export async function headers(): Promise<Headers> {
	const context = storage.getStore();
	return context ? new Headers(context.headers) : new Headers();
}
export async function cookies(): Promise<CookieJar> {
	const context = storage.getStore();
	return context ? new CookieJar(context.headers, context.response) : new CookieJar(new Headers());
}
