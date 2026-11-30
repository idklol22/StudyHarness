/**
 * T167 review — behavioral tests for the route cross-fade and the presence
 * cache. linkedom, never jsdom. next/navigation is stubbed with registerHooks
 * (see tests/subjects-overview-second-click.test.tsx for the pattern) so the
 * real route-transition component can be exercised without a Next router.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const navStub = `
export const useRouter = () => ({
  push(p) { globalThis.__lhNav.pushes.push(p); },
  prefetch(p) { globalThis.__lhNav.prefetches.push(p); },
  replace() {}, refresh() {}, back() {}, forward() {},
});
export const usePathname = () => globalThis.__lhNav.pathname;
export const useSearchParams = () => new URLSearchParams();
export const redirect = () => {}; export const notFound = () => {};
`;

registerHooks({
	resolve(specifier, context, nextResolve) {
		return specifier === "next/navigation"
			? { url: "stub:lh-navigation", shortCircuit: true }
			: nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		return url === "stub:lh-navigation"
			? { format: "module", source: navStub, shortCircuit: true }
			: nextLoad(url, context);
	},
});

const { MAIN_ROUTES, RoutePresence, useRouteTransition } = await import("../components/ui/route-transition.tsx");

interface NavState {
	pathname: string;
	pushes: string[];
	prefetches: string[];
}
const nav: NavState = { pathname: "/", pushes: [], prefetches: [] };
(globalThis as Record<string, unknown>).__lhNav = nav;

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

let root: Root | undefined;
let host: Element | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	host?.remove();
	host = undefined;
	nav.pathname = "/";
	nav.pushes = [];
	nav.prefetches = [];
	Reflect.deleteProperty(dom.document, "startViewTransition");
});

function mount(node: React.ReactNode): void {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
}

describe("route cross-fade (behavioral)", () => {
	it("flushes the rail highlight and waits for the pathname commit before the snapshot", async () => {
		let callback: (() => void | Promise<unknown>) | undefined;
		Object.defineProperty(dom.document, "startViewTransition", {
			configurable: true,
			value: (cb: () => void | Promise<unknown>) => { callback = cb; return { finished: Promise.resolve() }; },
		});

		function Harness() {
			const { pending, navigate } = useRouteTransition();
			return <div>
				<span data-testid="pending">{pending ?? "none"}</span>
				<button data-testid="go" onClick={() => navigate("/subjects")}>go</button>
			</div>;
		}

		mount(<Harness />);
		await act(async () => root!.render(<Harness />));
		assert.deepEqual(nav.prefetches, [...MAIN_ROUTES], "every main door is prefetched at startup");

		await act(async () => {
			document.querySelector<HTMLElement>('[data-testid="go"]')!.click();
		});
		// flushSync: the highlight is committed before the click handler returns.
		assert.equal(document.querySelector('[data-testid="pending"]')!.textContent, "/subjects");
		assert.ok(callback, "startViewTransition was called");

		// The browser (the stub here) invokes the callback; that is when the
		// router push happens and the promise is handed back for the snapshot.
		const waitedOn = callback!();
		assert.deepEqual(nav.pushes, ["/subjects"]);
		assert.ok(waitedOn instanceof Promise, "the callback returns a promise to the browser");
		let settled = false;
		void waitedOn!.then(() => { settled = true; });
		await Promise.resolve();
		assert.equal(settled, false, "the new snapshot is still waiting for the route commit");

		nav.pathname = "/subjects";
		await act(async () => root!.render(<Harness />));
		await waitedOn;
		assert.equal(settled, true, "pathname change releases the snapshot");
		assert.equal(document.querySelector('[data-testid="pending"]')!.textContent, "none");
	});

	it("does not take the new snapshot before the route commits, even after 2s", async () => {
		let callback: (() => void | Promise<unknown>) | undefined;
		Object.defineProperty(dom.document, "startViewTransition", {
			configurable: true,
			value: (cb: () => void | Promise<unknown>) => { callback = cb; return { finished: Promise.resolve() }; },
		});

		function Harness() {
			const { pending, navigate } = useRouteTransition();
			return <div>
				<span data-testid="pending">{pending ?? "none"}</span>
				<button data-testid="go" onClick={() => navigate("/subjects")}>go</button>
			</div>;
		}

		mount(<Harness />);
		await act(async () => root!.render(<Harness />));
		await act(async () => { document.querySelector<HTMLElement>('[data-testid="go"]')!.click(); });
		const waitedOn = callback!();
		assert.ok(waitedOn instanceof Promise, "the callback returns a promise to the browser");
		let settled = false;
		void waitedOn.then(() => { settled = true; });
		await new Promise((resolve) => setTimeout(resolve, 2100));
		assert.equal(settled, false, "a backstop timer must not resolve the commit promise early");

		nav.pathname = "/subjects";
		await act(async () => root!.render(<Harness />));
		await waitedOn;
		assert.equal(settled, true, "only the real pathname commit releases the snapshot");
		assert.equal(document.querySelector('[data-testid="pending"]')!.textContent, "none");
	});

	it("navigates directly without startViewTransition (silent fallback)", async () => {
		function Harness() {
			const { navigate } = useRouteTransition();
			return <button data-testid="go" onClick={() => navigate("/workspace")}>go</button>;
		}
		mount(<Harness />);
		await act(async () => root!.render(<Harness />));
		await act(async () => { document.querySelector<HTMLElement>('[data-testid="go"]')!.click(); });
		assert.deepEqual(nav.pushes, ["/workspace"]);
	});
});

describe("RoutePresence (behavioral)", () => {
	it("restores the last COMMITTED tree when a visited route is revisited", async () => {
		const render = (pathname: string, label: string) => {
			nav.pathname = pathname;
			return <RoutePresence><p data-testid="page">{label}</p></RoutePresence>;
		};
		mount(render("/", "home-committed"));
		await act(async () => root!.render(render("/", "home-committed")));
		assert.equal(document.querySelectorAll("[data-lh-route]").length, 1);

		await act(async () => root!.render(render("/subjects", "subjects-committed")));
		const slots = () => [...document.querySelectorAll<HTMLElement>("[data-lh-route]")];
		assert.deepEqual(slots().map((s) => s.getAttribute("data-lh-route")), ["/", "/subjects"]);
		assert.equal(slots()[0]!.textContent, "home-committed");
		assert.equal(slots()[0]!.className, "lh-route-paused");
		assert.equal(slots()[0]!.hasAttribute("hidden"), true);
		assert.equal(slots()[0]!.getAttribute("aria-hidden"), "true");
		assert.equal(slots()[0]!.hasAttribute("inert"), true);
		assert.equal(slots()[1]!.textContent, "subjects-committed");

		// Going back renders the active route from the router and the inactive
		// one from the cache — neither is re-fetched or replaced by a render
		// that never committed.
		await act(async () => root!.render(render("/", "home-revisited")));
		assert.equal(slots()[0]!.textContent, "home-revisited");
		assert.equal(slots()[1]!.textContent, "subjects-committed");
		assert.equal(slots()[1]!.className, "lh-route-paused");
	});
});
