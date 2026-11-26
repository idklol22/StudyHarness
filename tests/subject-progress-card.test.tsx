import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubjectProgressCard } from "../components/study/subject-progress-card.tsx";
import type { PickUps } from "../src/core";

const documentFor = (node: React.ReactNode) =>
	parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

const picks: PickUps = {
	file: {
		title: "Lecture One", sub: "Stopped on page 4 of 10", cta: "Continue",
		href: "/subjects/s1/read/m1?page=4",
	},
	chat: { title: "Chat c1", sub: "Chat · 2d ago", cta: "Open", href: "/chat/c1" },
};

describe("SubjectProgressCard", () => {
	it("renders the shared reading total, both pick-up rows and the primary fill width", () => {
		const document = documentFor(<SubjectProgressCard totals={{ pages: 517, readPages: 332, readPct: 64 }} pick={picks} />);
		assert.match(document.body.textContent!, /Pages read/);
		assert.match(document.body.textContent!, /332 \/ 517/);
		assert.match(document.body.textContent!, /Pick up/);
		assert.match(document.body.textContent!, /Lecture One/);
		assert.match(document.body.textContent!, /Stopped on page 4 of 10/);
		assert.match(document.body.textContent!, /Chat c1/);

		const links = [...document.querySelectorAll("a")];
		assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/subjects/s1/read/m1?page=4", "/chat/c1"]);
		for (const link of links) {
			const classes = link.className.split(" ");
			for (const token of ["min-h-[46px]", "border-t", "hover:bg-accent/60", "focus-visible:ring-2", "focus-visible:ring-ring"]) {
				assert.ok(classes.includes(token), token);
			}
		}
		assert.equal(document.querySelector(".bg-primary")?.getAttribute("style"), "width:64%");
	});

	it("renders 0 / 0, a zero fill and both empty rows when nothing is there", () => {
		const document = documentFor(<SubjectProgressCard totals={{ pages: 0, readPages: 0, readPct: 0 }} pick={{}} />);
		assert.match(document.body.textContent!, /0 \/ 0/);
		assert.equal(document.querySelectorAll("a").length, 0);
		assert.match(document.body.textContent!, /No file to pick up\./);
		assert.match(document.body.textContent!, /No chats here yet\./);
		assert.equal(document.querySelector(".bg-primary")?.getAttribute("style"), "width:0%");
	});
});
