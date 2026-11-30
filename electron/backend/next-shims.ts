/**
 * Web-standard stand-ins for the handful of `next/server` and `next/headers`
 * helpers a route handler might reach for. None of the 74 current handlers
 * imports them, but the bundler aliases those specifiers here so a handler
 * keeps running unchanged outside Next.
 */

class CookieJar {
	private readonly headers: Headers;
	private readonly request: boolean;
	constructor(headers: Headers, request = false) {
		this.headers = headers;
		this.request = request;
	}
	private read(): Map<string, string> {
		const jar = new Map<string, string>();
		for (const part of (this.headers.get("cookie") ?? "").split(";")) {
			const index = part.indexOf("=");
			if (index < 1) continue;
			jar.set(part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim()));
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
	set(name: string, value: string) {
		const jar = this.read();
		jar.set(name, value);
		this.headers.set("cookie", [...jar].map(([key, item]) => `${key}=${encodeURIComponent(item)}`).join("; "));
		return this;
	}
	delete(name: string) {
		const jar = this.read();
		const existed = jar.delete(name);
		this.headers.set("cookie", [...jar].map(([key, item]) => `${key}=${encodeURIComponent(item)}`).join("; "));
		return existed;
	}
	clear() { this.headers.delete("cookie"); return this; }
}

export class NextRequest extends Request {
	readonly nextUrl: URL;
	readonly cookies: CookieJar;
	constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input, init);
		this.nextUrl = new URL(this.url);
		this.cookies = new CookieJar(this.headers, true);
	}
}

export const NextResponse = {
	json(body: unknown, init?: ResponseInit) { return Response.json(body, init); },
	redirect(url: string | URL, init?: ResponseInit) {
		return new Response(null, { ...init, status: init?.status ?? 307, headers: { ...Object.fromEntries(init?.headers ? new Headers(init.headers) : []), Location: String(url) } });
	},
	rewrite(url: string | URL, init?: ResponseInit) {
		return new Response(null, { ...init, headers: { ...Object.fromEntries(init?.headers ? new Headers(init.headers) : []), "x-middleware-rewrite": String(url) } });
	},
	next(init?: { headers?: HeadersInit }) {
		const response = new Response(null, { status: 200 });
		if (init?.headers) for (const [name, value] of new Headers(init.headers)) response.headers.set(name, value);
		response.headers.set("x-middleware-next", "1");
		return response;
	},
};

let currentHeaders = new Headers();
/** Bind the active request's headers for the duration of one dispatch. */
export function setShimHeaders(headers: Headers) { currentHeaders = headers; }
export async function headers() { return new Headers(currentHeaders); }
export async function cookies() { return new CookieJar(currentHeaders); }
