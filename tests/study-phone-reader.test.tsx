/**
 * T133 — the phone-aware note reader renders prose through HostMarkdown and
 * turns whole media tokens into an <img> and an inline AudioPlayer. Linkedom
 * shim follows tests/today-screen.test.tsx and tests/phone-ui.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { NoteContent } = await import("../components/study/note-content.tsx");
const IMAGE_SHA = "a".repeat(64);
const AUDIO_SHA = "b".repeat(64);
const subjectId = "sub_1";
const mediaOf = (sha: string) => {
	if (sha === IMAGE_SHA) return { name: "photo.png", mime: "image/png", type: "image" as const };
	if (sha === AUDIO_SHA) return { name: "voice.m4a", mime: "audio/mp4", type: "audio" as const, durationSec: 42 };
	return undefined;
};
const served = /^\/api\/study\/subjects\/sub_1\/files\//;

it("renders a heading plus inline image and audio tokens, never a raw <pre>", () => {
	const text = `# Lab notes\n\n![photo](phone://${IMAGE_SHA})\n\n[voice](phone://${AUDIO_SHA})\n`;
	const html = renderToStaticMarkup(<NoteContent text={text} subjectId={subjectId} mediaOf={mediaOf} />);
	const { document: doc } = parseHTML(`<html><body>${html}</body></html>`);
	const note = doc.querySelector('[data-testid="phone-note"]') as HTMLElement | null;
	assert.ok(note, "the note column renders");
	assert.ok(note!.className.includes("max-w-[760px]"));
	assert.ok(doc.querySelector("h1")?.textContent?.includes("Lab notes"));
	const img = doc.querySelector("img");
	assert.ok(img, "an inline image renders");
	assert.match(img!.getAttribute("src") ?? "", served);
	assert.equal(img!.getAttribute("loading"), "lazy");
	assert.ok(doc.querySelector(`img[src^="/api/study/subjects/${subjectId}/files/"]`));
	const audio = doc.querySelector("audio");
	assert.ok(audio, "a hidden audio element renders");
	assert.match(audio!.querySelector("source")?.getAttribute("src") ?? "", served);
	assert.ok(doc.querySelector('[data-testid="audio-player"]'));
	assert.ok(doc.querySelector('[data-testid="audio-bar"]'));
	assert.ok(doc.querySelector('[data-testid="audio-play"]'));
	assert.ok(doc.querySelector('[data-testid="audio-seek"][aria-label="Seek"]'));
	assert.ok(doc.querySelector('[data-testid="audio-time"]'));
	assert.ok(doc.querySelector('[data-testid="audio-speed"]'));
	assert.equal(doc.querySelector("pre"), null, "prose is Markdown, not a raw pre block");
	assert.equal(doc.querySelector("textarea"), null, "rendered view is never a textarea");
});

it("renders a .txt prose phone note as Markdown with no <pre> wrapper", () => {
	const text = "Just plain prose, no markdown syntax.";
	const html = renderToStaticMarkup(<NoteContent text={text} subjectId={subjectId} mediaOf={mediaOf} fileName="phone-note.txt" />);
	const { document: doc } = parseHTML(`<html><body>${html}</body></html>`);
	assert.ok(doc.body.textContent?.includes(text));
	assert.equal(doc.querySelector("pre"), null);
	assert.ok(doc.querySelector('[data-testid="phone-note"]'));
});

it("clicking an inline image opens the viewer and Escape closes it", async () => {
	const dom = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, {
		window: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		Node: dom.window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	const flush = async () => { await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); }); };
	try {
		// Media-only note: no prose, so the render needs no Markdown context.
		await act(async () => { root.render(<NoteContent text={`![photo](phone://${IMAGE_SHA})`} subjectId={subjectId} mediaOf={mediaOf} />); });
		await flush();
		assert.equal(document.querySelector('[data-testid="image-viewer"]'), null);
		const img = document.querySelector("img")!;
		await act(async () => { img.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await flush();
		const viewer = document.querySelector('[data-testid="image-viewer"]') as HTMLElement | null;
		assert.ok(viewer, "the viewer opens on image click");
		assert.match(viewer!.querySelector("img")?.getAttribute("src") ?? "", served);
		const escape = new dom.window.Event("keydown", { bubbles: true }) as Event & { key?: string };
		Object.defineProperty(escape, "key", { value: "Escape" });
		await act(async () => { window.dispatchEvent(escape); });
		await flush();
		assert.equal(document.querySelector('[data-testid="image-viewer"]'), null, "Escape closes it");
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});
