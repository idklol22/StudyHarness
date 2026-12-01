/** stdio host for the shared dispatcher (T171).
 *
 * This is the native app's transport, not a second backend: one compact JSON
 * line in (native/PROTOCOL.md) becomes one web Request for CA's `dispatch`,
 * and its web Response becomes either one JSON line (normal body) or a series
 * of `{id, chunk}` lines followed by `{id, end:true}` (SSE streams). Chunks
 * are written as the response body yields them, and requests are handled
 * concurrently so a slow stream never blocks a quick GET.
 *
 * stdout carries protocol ONLY. Diagnostics go to stderr. The desktop
 * capability token is read from this child's ENVIRONMENT (set by lh-client)
 * and attached to every Request; it never crosses the wire.
 */
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { DESKTOP_HEADER, dispatch as realDispatch } from "./dispatch.ts";

/** The origin used to build the in-process Request. The dispatcher treats it
 *  as the trusted app origin via LH_APP_ORIGIN (set by the host/Rust client). */
export const ORIGIN = "http://lh.local";

export type Dispatch = (request: Request) => Promise<Response>;

export interface WireRequest {
	id: number;
	method: string;
	path: string;
	headers: Record<string, string>;
	body: unknown;
}

export interface WireResponse {
	id: number;
	status: number;
	headers: Record<string, string>;
	body: string;
}
export interface WireChunk { id: number; chunk: string }
export interface WireEnd { id: number; end: true }
export type WireFrame = WireResponse | WireChunk | WireEnd;

export interface HostOptions {
	/** Injectable for tests; defaults to CA's shared dispatcher. */
	dispatch?: Dispatch;
	/** Token source; defaults to this child's environment. */
	env?: Record<string, string | undefined>;
	/** Diagnostics sink; stdout is reserved for the protocol. */
	log?: (message: string) => void;
}

class BadRequest extends Error {
	constructor(message: string) { super(message); this.name = "BadRequest"; }
}

/** Recover an id from a bad line so the reply is still correlated. */
function readId(line: string): number {
	try {
		const value: unknown = JSON.parse(line);
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const id = (value as Record<string, unknown>).id;
			if (Number.isSafeInteger(id) && (id as number) >= 0) return id as number;
		}
	} catch { /* no id on a broken line */ }
	return 0;
}

/** Parse and validate one request line. A malformed line still yields an id
 *  (0 when none could be read) so the client can discard the error reply. */
export function parseRequest(line: string): WireRequest {
	let value: unknown;
	try { value = JSON.parse(line); }
	catch { throw new BadRequest("Invalid JSON request line"); }
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new BadRequest("Request must be a JSON object");
	const record = value as Record<string, unknown>;
	const id = record.id;
	if (!Number.isSafeInteger(id) || (id as number) < 0) throw new BadRequest("Request id must be a non-negative integer");
	const method = record.method;
	const path = record.path;
	if (typeof method !== "string" || !method.trim()) throw new BadRequest("Request method must be a string");
	// `new URL("//host/x", ORIGIN)` would escape to another origin. Only a
	// single leading slash and forward slashes are backend-relative paths.
	if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
		throw new BadRequest("Request path must start with a single /");
	}
	const headers: Record<string, string> = {};
	if (record.headers !== undefined && record.headers !== null) {
		if (typeof record.headers !== "object" || Array.isArray(record.headers)) throw new BadRequest("Request headers must be an object");
		for (const [name, header] of Object.entries(record.headers as Record<string, unknown>)) {
			if (typeof header !== "string") throw new BadRequest(`Header ${name} must be a string`);
			headers[name] = header;
		}
	}
	return { id: id as number, method: method.toUpperCase(), path, headers, body: record.body ?? null };
}

/** Build the web Request CA's dispatcher expects. The token is added here,
 *  from the child's env, so it is never exposed on stdout or in a CLI arg. */
export function buildRequest(request: WireRequest, env: Record<string, string | undefined>): Request {
	let url: URL;
	try { url = new URL(request.path, ORIGIN); }
	catch { throw new BadRequest("Invalid request path"); }
	if (url.origin !== ORIGIN || url.username || url.password) throw new BadRequest("Request path must be backend-relative");
	const headers = new Headers(request.headers);
	const token = env.LH_DESKTOP_API_SECRET;
	if (token) headers.set(DESKTOP_HEADER, token);
	const init: RequestInit = { method: request.method, headers };
	if (request.body !== null && request.method !== "GET" && request.method !== "HEAD") {
		init.body = typeof request.body === "string" ? request.body : JSON.stringify(request.body);
		if (!headers.has("content-type")) headers.set("content-type", "application/json");
	}
	return new Request(url, init);
}

function headersOf(response: Response): Record<string, string> {
	const result: Record<string, string> = {};
	response.headers.forEach((value, name) => { result[name] = value; });
	return result;
}

function isStream(response: Response): boolean {
	return /^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "");
}

function errorFrame(id: number, status: number, message: string): WireResponse {
	return {
		id,
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store" },
		body: JSON.stringify({ error: message }),
	};
}

/** Handle one line. Never rejects: transport and handler failures become
 *  error responses, matching the protocol's "one reply per request" rule. */
export async function handleLine(line: string, emit: (frame: WireFrame) => void, options: HostOptions = {}): Promise<void> {
	let id = readId(line);
	const log = options.log ?? ((message: string) => process.stderr.write(`${message}\n`));
	const dispatch = options.dispatch ?? realDispatch;
	const env = options.env ?? process.env;
	try {
		const request = parseRequest(line);
		id = request.id;
		const response = await dispatch(buildRequest(request, env));
		if (!isStream(response)) {
			emit({ id, status: response.status, headers: headersOf(response), body: await response.text() });
			return;
		}
		const reader = response.body?.getReader();
		if (!reader) { emit({ id, end: true }); return; }
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) emit({ id, chunk: Buffer.from(value).toString("base64") });
		}
		emit({ id, end: true });
	} catch (error) {
		// Never echo the error object or a stack; only a short message to
		// stderr and a sanitized error response on stdout.
		const message = error instanceof Error ? error.message : String(error);
		log(`[sidecar] request ${id} failed: ${message}`);
		emit(errorFrame(id, error instanceof BadRequest ? 400 : 500, error instanceof BadRequest ? message : "Internal Server Error"));
	}
}

/** Drive many lines concurrently by id. `emit` is called in the order frames
 *  are produced (one write per frame); callers may serialize it if the output
 *  cannot tolerate interleaved writes. */
export async function serve(
	lines: AsyncIterable<string> | Iterable<string>,
	emit: (frame: WireFrame) => void,
	options: HostOptions = {},
): Promise<void> {
	const running = new Set<Promise<void>>();
	for await (const line of lines) {
		const task = handleLine(line, emit, options);
		running.add(task);
		void task.then(() => { running.delete(task); });
	}
	await Promise.all([...running]);
}

/** One `write` per frame: no two concurrent handlers can interleave a line. */
export function makeWriter(output: { write(chunk: string): unknown }): (frame: WireFrame) => void {
	let tail: Promise<void> = Promise.resolve();
	return (frame: WireFrame) => {
		tail = tail.then(() => { output.write(`${JSON.stringify(frame)}\n`); });
	};
}

/** Decode STDIN incrementally: a pipe read can split a multibyte UTF-8
 *  character (é, CJK, emoji) across two chunks. Decoding each chunk with
 *  `toString("utf8")` would replace it with U+FFFD before the line is even
 *  complete, silently corrupting request bodies. */
export async function* stdinLines(input: AsyncIterable<string | Buffer>): AsyncGenerator<string> {
	const decoder = new StringDecoder("utf8");
	let buffered = "";
	for await (const chunk of input) {
		buffered += typeof chunk === "string" ? chunk : decoder.write(chunk);
		let newline: number;
		while ((newline = buffered.indexOf("\n")) >= 0) {
			const line = buffered.slice(0, newline);
			buffered = buffered.slice(newline + 1);
			yield line.endsWith("\r") ? line.slice(0, -1) : line;
		}
	}
	buffered += decoder.end();
	if (buffered.trim()) yield buffered;
}

/** Serialize stdout writes; a stream must not splice a chunk into another
 *  request's response line. */
function outWriter(output: { write(chunk: string): unknown }): (frame: WireFrame) => void {
	return makeWriter(output);
}

if (import.meta.main) {
	// config.ROOT of the bundled dispatcher is import.meta.url; in a SEA that
	// is the executable, so cwd-relative runtime assets live beside it.
	try { process.chdir(path.dirname(fileURLToPath(import.meta.url))); } catch { /* stdin host may run from anywhere */ }
	process.env.LH_APP_ORIGIN ??= ORIGIN;
	void serve(stdinLines(process.stdin), outWriter(process.stdout)).catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`[sidecar] fatal: ${message}\n`);
		process.exitCode = 1;
	});
}
