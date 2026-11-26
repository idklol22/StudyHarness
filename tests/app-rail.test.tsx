/**
 * T76 — the slim app rail. Static render of the PURE view (the classic-JSX
 * shim below keeps it consistent with the other UI tests; no router, no
 * SidebarProvider, no browser needed). What's pinned here is the markup a
 * learner actually sees: the rail's width, the item order and hrefs, the
 * reserved Exams door, the active-state rules, and the drawer handle's
 * aria-expanded. The connected AppRail only supplies hooks.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRailView } from "../components/app-rail.tsx";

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

	it("puts the logo first, then Today, Subjects, Phone, Exams, the spacer, Chats and Settings", () => {
		const { doc } = render("/chat/new");
		const items = children("/chat/new");
		assert.equal(items.length, 8, "logo + six items + the flex-1 spacer");
		assert.deepEqual(items.map((el) => el.textContent?.trim()), [
			"", "Today", "Subjects", "Phone", "Exams", "", "Chats", "Settings",
		]);
		assert.deepEqual(items.map((el) => el.tagName), [
			"A", "A", "A", "A", "SPAN", "DIV", "BUTTON", "A",
		]);
		assert.match(items[5]!.className, /flex-1/, "the spacer keeps Chats/Settings bottom-pinned");

		const links = [...doc.querySelectorAll("a")];
		assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/", "/", "/subjects", "/phone", "/settings"]);
		assert.deepEqual(links.map((a) => a.getAttribute("aria-label")), ["Home", "Today", "Subjects", "Phone, 0 unread", "Settings"]);
		assert.match(links[0]!.querySelector("svg")!.getAttribute("class") ?? "", /size-6/, "LhMark at 24px");

		const source = readFileSync(new URL("../components/app-rail.tsx", import.meta.url), "utf8");
		for (const icon of ["CalendarIcon", "WaypointsIcon", "SmartphoneIcon", "FileCheck2Icon", "MessageSquareIcon", "SettingsIcon"]) {
			assert.match(source, new RegExp(icon), `${icon} is the item glyph`);
		}
	});

	it("reserves Exams as a non-interactive door: title, no href, no focus, never active", () => {
		const exams = children("/")[4]!;
		assert.equal(exams.tagName, "SPAN");
		assert.equal(exams.getAttribute("title"), "Exams come later");
		assert.equal(exams.getAttribute("aria-disabled"), "true");
		assert.equal(exams.getAttribute("tabindex"), "-1");
		assert.equal(exams.hasAttribute("href"), false);
		assert.equal(exams.hasAttribute("aria-current"), false);
		assert.match(exams.className, /opacity-35 cursor-default/);
		for (const pathname of ["/", "/subjects", "/subjects/x", "/chat/new"]) {
			assert.equal(children(pathname)[4]!.hasAttribute("aria-current"), false);
		}
	});

	it("marks Today active only at / and Subjects active at /subjects and below", () => {
		for (const pathname of ["/", "/chat/new", "/subjects", "/subjects/abc", "/subjects/abc/topic"]) {
			const items = children(pathname);
			const today = items[1]!, subjects = items[2]!;
			assert.equal(today.getAttribute("aria-current"), pathname === "/" ? "page" : null, `Today at ${pathname}`);
			assert.equal(
				subjects.getAttribute("aria-current"),
				pathname.startsWith("/subjects") ? "page" : null,
				`Subjects at ${pathname}`,
			);
			if (pathname === "/") {
				assert.match(today.className, /bg-accent text-foreground/);
				assert.match(today.className, /shadow-\[inset_2px_0_0_var\(--primary\)\]/);
			}
			if (pathname.startsWith("/subjects")) {
				assert.match(subjects.className, /bg-accent text-foreground/);
				assert.match(subjects.className, /shadow-\[inset_2px_0_0_var\(--primary\)\]/);
			}
		}
	});

	it("reports the drawer state on the Chats handle and highlights it while open", () => {
		const closed = children("/chat/new")[6]!;
		assert.equal(closed.getAttribute("aria-expanded"), "false");
		assert.equal(closed.hasAttribute("aria-current"), false);
		const open = children("/chat/new", true)[6]!;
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
