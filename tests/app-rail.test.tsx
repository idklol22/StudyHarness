/**
 * T76 — the slim app rail. Static render of the PURE view (the classic-JSX
 * shim below keeps it consistent with the other UI tests; no router, no
 * SidebarProvider, no browser needed). What's pinned here is the markup a
 * learner actually sees: the rail's width, the item order and hrefs, the
 * reserved Exams door, the active-state rules, and the drawer handle's
 * aria-expanded. The connected AppRail only supplies hooks.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, afterEach } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRailView } from "../components/app-rail.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
let restoreGlobals: (() => void) | undefined;
const originalFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined;
	restoreGlobals?.(); restoreGlobals = undefined;
	globalThis.fetch = originalFetch;
});

function render(pathname: string, drawerOpen = false) {
	const html = renderToStaticMarkup(
		<AppRailView pathname={pathname} drawerOpen={drawerOpen} onToggleDrawer={() => {}} phoneUnread={0} />,
	);
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	return { html, doc, nav: doc.querySelector("nav")! };
}

const children = (pathname: string, drawerOpen = false) =>
	[...render(pathname, drawerOpen).nav.querySelectorAll(":scope > div:last-child > *")];

describe("T76 app rail markup", () => {
	it("is a 64px, non-shrinking rail whose flex column carries the spacing", () => {
		const { html, nav } = render("/chat/new");
		assert.equal(
			nav.className,
			"relative z-30 w-16 shrink-0 h-dvh border-r border-border bg-background",
		);
		assert.match(html, /style="display:flex;flex-direction:column"/);
		assert.match(nav.className, /shrink-0/);
		assert.match(html, /flex flex-1 flex-col items-center gap-1 py-2\.5/);
		assert.doesNotMatch(nav.className, /backdrop-blur|bg-\[#/, "no glass, no hard-coded hex");
	});

	it("puts the logo first, then Today, Subjects, Workspace, Phone, Exams, the spacer, Chats and Settings", () => {
		const { doc } = render("/chat/new");
		const items = children("/chat/new");
		assert.equal(items.length, 9, "logo + seven items + the flex-1 spacer");
		assert.deepEqual(items.map((el) => el.textContent?.trim()), [
			"", "Today", "Subjects", "Workspace", "Phone", "Exams", "", "Chats", "Settings",
		]);
		assert.deepEqual(items.map((el) => el.tagName), [
			"A", "A", "A", "A", "A", "SPAN", "DIV", "BUTTON", "BUTTON",
		]);
		assert.match(items[6]!.className, /flex-1/, "the spacer keeps Chats/Settings bottom-pinned");

		const links = [...doc.querySelectorAll("a")];
		assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/", "/", "/subjects", "/workspace", "/phone"]);
		assert.deepEqual(links.map((a) => a.getAttribute("aria-label")), ["Home", "Today", "Subjects", "Workspace", "Phone, 0 unread"]);
		assert.match(links[0]!.querySelector("svg")!.getAttribute("class") ?? "", /size-6/, "LhMark at 24px");

		const settings = items[8]!;
		assert.equal(settings.tagName, "BUTTON", "Settings opens the dialog, it does not navigate");
		assert.equal(settings.getAttribute("type"), "button");
		assert.equal(settings.getAttribute("aria-label"), "Settings");
		assert.equal(settings.hasAttribute("href"), false, "no /settings link from the rail");

		const source = readFileSync(new URL("../components/app-rail.tsx", import.meta.url), "utf8");
		for (const icon of ["CalendarIcon", "WaypointsIcon", "LayoutPanelLeftIcon", "SmartphoneIcon", "FileCheck2Icon", "MessageSquareIcon", "SettingsIcon"]) {
			assert.match(source, new RegExp(icon), `${icon} is the item glyph`);
		}
	});

	it("reserves Exams as a non-interactive door: title, no href, no focus, never active", () => {
		const exams = children("/")[5]!;
		assert.equal(exams.tagName, "SPAN");
		assert.equal(exams.getAttribute("title"), "Exams come later");
		assert.equal(exams.getAttribute("aria-disabled"), "true");
		assert.equal(exams.getAttribute("tabindex"), "-1");
		assert.equal(exams.hasAttribute("href"), false);
		assert.equal(exams.hasAttribute("aria-current"), false);
		assert.match(exams.className, /opacity-35 cursor-default/);
		for (const pathname of ["/", "/subjects", "/workspace", "/subjects/x", "/chat/new"]) {
			assert.equal(children(pathname)[5]!.hasAttribute("aria-current"), false);
		}
	});

	it("marks Today active only at /, Subjects at /subjects and below, Workspace at /workspace and below", () => {
		for (const pathname of ["/", "/chat/new", "/subjects", "/subjects/abc", "/subjects/abc/topic", "/workspace", "/workspace/x"]) {
			const items = children(pathname);
			const today = items[1]!, subjects = items[2]!, workspace = items[3]!;
			assert.equal(today.getAttribute("aria-current"), pathname === "/" ? "page" : null, `Today at ${pathname}`);
			assert.equal(
				subjects.getAttribute("aria-current"),
				pathname.startsWith("/subjects") ? "page" : null,
				`Subjects at ${pathname}`,
			);
			assert.equal(
				workspace.getAttribute("aria-current"),
				pathname === "/workspace" || pathname.startsWith("/workspace/") ? "page" : null,
				`Workspace at ${pathname}`,
			);
			if (pathname === "/") {
				assert.match(today.className, /bg-accent text-foreground/);
				assert.match(today.className, /shadow-\[inset_2px_0_0_var\(--primary\)\]/);
			}
			if (pathname.startsWith("/subjects")) {
				assert.match(subjects.className, /bg-accent text-foreground/);
				assert.match(subjects.className, /shadow-\[inset_2px_0_0_var\(--primary\)\]/);
			}
			if (pathname.startsWith("/workspace")) {
				assert.match(workspace.className, /bg-accent text-foreground/);
				assert.match(workspace.className, /shadow-\[inset_2px_0_0_var\(--primary\)\]/);
			}
		}
	});

	it("reports the drawer state on the Chats handle and highlights it while open", () => {
		const closed = children("/chat/new")[7]!;
		assert.equal(closed.getAttribute("aria-expanded"), "false");
		assert.equal(closed.hasAttribute("aria-current"), false);
		const open = children("/chat/new", true)[7]!;
		assert.equal(open.getAttribute("aria-expanded"), "true");
		assert.equal(open.getAttribute("aria-current"), "page");
		assert.match(open.className, /bg-accent text-foreground/);
		const source = readFileSync(new URL("../components/app-rail.tsx", import.meta.url), "utf8");
		assert.match(source, /<Hint label="Chats" action="toggle-sidebar" side="right">/);
		assert.match(source, /onClick=\{onToggleDrawer\}/);
	});

	it("moves the macOS traffic-light clearance to a first-in-DOM drag strip", () => {
		const { doc, nav, html } = render("/");
		const strip = nav.firstElementChild!;
		assert.match(strip.className, /lh-drag/);
		assert.equal(strip.getAttribute("aria-hidden"), "true");
		assert.match(html, /--lh-traffic-lights-height/);
		assert.match(html, /--lh-zoom/);
		for (const control of nav.querySelectorAll("a, button, [aria-disabled='true']")) {
			assert.match(control.className, /lh-no-drag/, `${control.tagName} is a no-drag island`);
		}
		assert.equal(doc.querySelector(".lh-lights-gutter"), null, "the drawer keeps lh-drag but not the lights gutter");
		assert.match(readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8"), /className="lh-drag flex items-center justify-between px-4 py-3"/);
	});
});

it("the Settings rail button opens the dialog in place, without navigating to /settings", async () => {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const globals = { React, self: dom.window, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	restore = installModalDom(dom);
	restoreGlobals = () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	// linkedom has no location/href of its own, so an `undefined === undefined`
	// check would be vacuous. Install browser-like navigation spies instead.
	const navigations: string[] = [];
	const locationDescriptor = Object.getOwnPropertyDescriptor(dom.window, "location");
	const historyDescriptor = Object.getOwnPropertyDescriptor(dom.window, "history");
	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: {
			href: "https://app.test/chat/new",
			assign: (url: string) => navigations.push(`assign:${url}`),
			replace: (url: string) => navigations.push(`replace:${url}`),
		},
	});
	Object.defineProperty(dom.window, "history", {
		configurable: true,
		value: {
			state: null,
			length: 1,
			pushState: (...args: unknown[]) => navigations.push(`pushState:${String(args[2])}`),
			replaceState: (...args: unknown[]) => navigations.push(`replaceState:${String(args[2])}`),
		},
	});
	globalThis.fetch = (async (input: unknown) => {
		const path = String(input);
		if (path === "/api/settings") return Response.json({ settings: { version: 1 } });
		if (path === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (path === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (path === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
		if (path === "/api/themes") return Response.json({ themes: [] });
		return Response.json({});
	}) as typeof fetch;
	const { createRoot } = await import("react-dom/client");
	root = createRoot(document.querySelector("#root")!);
	await act(async () => root!.render(
		<InteractionLayersProvider><SettingsDialogProvider>
			<AppRailView pathname="/chat/new" drawerOpen={false} onToggleDrawer={() => {}} phoneUnread={0} />
		</SettingsDialogProvider></InteractionLayersProvider>,
	));
	const button = document.querySelector<HTMLElement>("nav [aria-label='Settings']")!;
	assert.equal(button.tagName, "BUTTON", "the rail's Settings item is a button, not an anchor");
	assert.equal(button.hasAttribute("href"), false);
	await act(async () => button.click());
	assert.ok(document.querySelector('[data-testid="settings-dialog"]'), "clicking it opened the settings dialog");
	assert.deepEqual(navigations, [], "no router, location or history navigation happened");
	assert.equal(dom.window.location.href, "https://app.test/chat/new");
	if (locationDescriptor) Object.defineProperty(dom.window, "location", locationDescriptor);
	else Reflect.deleteProperty(dom.window, "location");
	if (historyDescriptor) Object.defineProperty(dom.window, "history", historyDescriptor);
	else Reflect.deleteProperty(dom.window, "history");
});
