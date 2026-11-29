/** The filed-audio bar's one control must both play and pause, and stay in
 *  sync when the media element is paused outside the button. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { AudioPlayer } = await import("../components/study/audio-player.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let root: Root;
let host: HTMLElement;

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		self: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

/** linkedom's media element has no playback; supply the tiny surface the bar uses. */
function mount() {
	let mediaPlaying = false;
	let pauses = 0;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => { root.render(<AudioPlayer src="/audio.mp3" name="Lecture" durationSec={90} />); });
	const media = host.querySelector("audio")!;
	Object.defineProperty(media, "paused", { configurable: true, get: () => !mediaPlaying });
	media.play = () => { mediaPlaying = true; return Promise.resolve(); };
	media.pause = () => {
		mediaPlaying = false;
		pauses++;
		media.dispatchEvent(new dom.window.Event("pause", { bubbles: true }));
	};
	return {
		button: () => host.querySelector('[data-testid="audio-play"]') as HTMLElement,
		media,
		pauses: () => pauses,
	};
}

function click(target: HTMLElement) {
	act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
}

describe("AudioPlayer toggle", () => {
	it("plays on the first click and pauses on the second", async () => {
		const { button, pauses } = mount();
		assert.equal(button().getAttribute("aria-label"), "Play");
		click(button());
		await act(async () => {});
		assert.equal(button().getAttribute("aria-label"), "Pause");
		click(button());
		await act(async () => {});
		assert.equal(button().getAttribute("aria-label"), "Play");
		assert.equal(pauses(), 1, "the media element was actually paused");
		act(() => { root.unmount(); });
		host.remove();
	});

	it("follows a pause fired by the media element itself", () => {
		const { button, media } = mount();
		click(button());
		act(() => { media.dispatchEvent(new dom.window.Event("pause", { bubbles: true })); });
		assert.equal(button().getAttribute("aria-label"), "Play");
		act(() => { root.unmount(); });
		host.remove();
	});
});
