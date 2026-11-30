"use strict";

/**
 * The MessagePort wire between the main process's protocol handler and the
 * utility process's dispatcher. Response headers arrive once as `meta`, the
 * body arrives as one `chunk` message per ReadableStream read, and `end`
 * closes the renderer's stream. A fake port is all the tests need.
 */
async function bridge(dispatch, message, port, options = {}) {
	const id = message.id;
	const active = options.active;
	try {
		const headers = new Headers(message.headers ?? {});
		const method = String(message.method ?? "GET").toUpperCase();
		const init = { method, headers };
		if (message.body && method !== "GET" && method !== "HEAD") init.body = message.body;
		const response = await dispatch(new Request(message.url, init));
		const headerEntries = [];
		response.headers.forEach((value, name) => headerEntries.push([name, value]));
		port.postMessage({ type: "meta", id, status: response.status, statusText: response.statusText, headers: headerEntries });
		if (!response.body) {
			port.postMessage({ type: "end", id });
			return;
		}
		const reader = response.body.getReader();
		active?.set(id, reader);
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				port.postMessage({ type: "chunk", id, data: value instanceof Uint8Array ? value : new Uint8Array(value) });
			}
		} finally {
			active?.delete(id);
		}
		port.postMessage({ type: "end", id });
	} catch (error) {
		port.postMessage({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
	}
}

module.exports = { bridge };
