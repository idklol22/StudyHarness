/**
 * T82 — Test me in the study chat.
 *
 * The action is a local draft write, not a send: the constant is pure, the
 * doctrine lives in the ONE shipped study-chat prompt file, and chat.tsx
 * supplies the callback only for placed study chats with no turn or
 * compaction in flight. The composer render pins are static (as in
 * render-composer.test.tsx) — click behaviour is pinned by the source read.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatSessionComposer } from "../components/composer.tsx";
import { TEST_ME_PROMPT } from "../src/core/study/test-me.ts";

function source(rel: string): string {
	return fs.readFileSync(path.resolve(import.meta.dirname, "..", rel), "utf8");
}

describe("TEST_ME_PROMPT", () => {
	it("is the exact backlog sentence", () => {
		assert.equal(TEST_ME_PROMPT, "Test me on this. Subjective questions, one at a time.");
	});

	it("appears once in the study-chat prompt", () => {
		const prompt = source("src/agent/study-chat-prompt.md");
		assert.equal(prompt.split(TEST_ME_PROMPT).length - 1, 1);
	});
});

describe("study-chat prompt testing section", () => {
	const prompt = source("src/agent/study-chat-prompt.md");

	it("asks one numbered open question at a time", () => {
		for (const phrase of ['"1 of 5"', "ONE open question at a time"]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});

	it("grades with citations, names gaps, and retries in the learner's words", () => {
		for (const phrase of [
			"cite the exact file and page",
			"name plainly what is missing",
			"try again in their own words",
		]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});

	it("leaves the existing study doctrine byte-identical", () => {
		for (const phrase of [
			"save_chat_notes",
			"Do not volunteer multiple-choice questions or flashcards",
			"(exact file name, p. N)",
			"show_figure",
			"Use LaTeX for maths",
		]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});
});

describe("chat.tsx test-me wiring", () => {
	const chat = source("components/chat.tsx");

	it("offers the action only for plain study chats with no turn or compaction in flight", () => {
		const at = chat.indexOf("onTestMe={plainStudy");
		assert.ok(at >= 0, "the prop must be gated by plainStudy");
		const handler = chat.slice(at, at + 220);
		assert.match(handler, /plainStudy && !busy && !compacting/);
		assert.match(handler, /applyText\(TEST_ME_PROMPT\)/);
		assert.match(handler, /composerInputRef\.current\?\.focus\(\)/);
		assert.ok(!handler.includes("prepareText"), "insertion is a draft write, never a send");
	});
});

describe("ChatSessionComposer test-me button", () => {
	function render(opts: { onTestMe?: () => void; busy?: boolean } = {}): string {
		return renderToStaticMarkup(React.createElement(ChatSessionComposer, {
			busy: opts.busy ?? false,
			value: "",
			revision: 0,
			onChange: () => {},
			onSend: () => {},
			onStop: () => {},
			sendAllowed: true,
			dictationActive: false,
			...(opts.onTestMe ? { onTestMe: opts.onTestMe } : {}),
		}));
	}

	it("is absent when no callback is supplied", () => {
		assert.ok(!render().includes('data-testid="study-test-me"'));
	});

	it("is a single labelled button when the callback is supplied", () => {
		const html = render({ onTestMe: () => {} });
		assert.equal(html.split('data-testid="study-test-me"').length - 1, 1);
		assert.ok(html.includes('aria-label="Test me"'), 'aria-label="Test me"');
		assert.match(html, /data-testid="study-test-me"[^>]*>Test me<\/button>/);
		assert.ok(html.includes('type="button"'), "never submits the form");
	});

	it("is present but disabled while busy", () => {
		const html = render({ onTestMe: () => {}, busy: true });
		assert.match(html, /data-testid="study-test-me"[^>]*disabled/);
	});
});
