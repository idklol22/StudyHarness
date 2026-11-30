/**
 * T167 — the View Transitions API seam.
 *
 * The helper is intentionally tiny and side-effect-free apart from calling
 * into the document: it is used by the rail's route links, but it can be
 * unit-tested with any object that exposes `startViewTransition`. Browsers
 * without the API (including Electron's older WebView2 builds) get the update
 * run directly — no error, no warning, no second code path for callers.
 *
 * An update MAY return a promise. It is forwarded verbatim to
 * `startViewTransition` so the browser takes its new snapshot only after the
 * route has actually committed: `router.push()` returns void and resolves in
 * its own time, so callers that need a real cross-fade pass a promise that
 * settles on the pathname change instead.
 */

export type ViewTransitionUpdate = () => void | Promise<unknown>;

export interface ViewTransitionCapableDocument {
	startViewTransition?: (callback: ViewTransitionUpdate) => unknown;
}

function currentDocument(): ViewTransitionCapableDocument | null {
	const scope = globalThis as { document?: ViewTransitionCapableDocument | null };
	return scope.document ?? null;
}

export function hasViewTransitions(doc: ViewTransitionCapableDocument | null = currentDocument()): boolean {
	return typeof doc?.startViewTransition === "function";
}

/**
 * Run `update` inside a view transition when the API is available, otherwise
 * run it immediately. A throwing implementation also falls back silently,
 * and never runs the update twice if it threw after calling the callback.
 * Whatever the update returns (in particular a promise) is returned by the
 * callback handed to `startViewTransition`, unaltered.
 */
export function runViewTransition(
	update: ViewTransitionUpdate,
	doc: ViewTransitionCapableDocument | null = currentDocument(),
): void {
	const start = doc?.startViewTransition;
	if (typeof start !== "function") {
		void update();
		return;
	}
	let invoked = false;
	try {
		start.call(doc, () => {
			invoked = true;
			return update();
		});
	} catch {
		if (!invoked) void update();
	}
}
