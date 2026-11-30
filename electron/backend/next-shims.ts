/**
 * Web-standard stand-ins for the handful of `next/server` and `next/headers`
 * helpers a route handler might reach for. None of the 74 current handlers
 * imports them, but the bundler aliases those specifiers here so a handler
 * keeps running unchanged outside Next.
 */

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

let currentHeaders = new Headers();
let currentResponse: Response | null = null;
/**
 * Bind the active request (and the response its cookies write to) for one
 * dispatch. Returns the response object whose Set-Cookie headers the caller
 * merges into the handler's actual Response; pass null to detach afterwards.
 */
export function setShimContext(headers: Headers | null): Response {
	const response = new Response(null);
	currentHeaders = headers ? new Headers(headers) : new Headers();
	currentResponse = headers ? response : null;
	return response;
}
export async function headers(): Promise<Headers> { return new Headers(currentHeaders); }
export async function cookies(): Promise<CookieJar> { return new CookieJar(currentHeaders, currentResponse ?? undefined); }
