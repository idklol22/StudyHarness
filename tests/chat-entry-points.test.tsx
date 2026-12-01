import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { workspaceChatHref } from "../components/study/workspace-chat-href.ts";
import { Composer } from "../components/composer.tsx";

describe("chat entry points", () => {
	it("targets the prerendered /workspace route, scoped by query, never Home", () => {
		assert.equal(workspaceChatHref("sub1"), "/workspace?chat=sub1");
		assert.equal(workspaceChatHref("sub1", "top1"), "/workspace?chat=sub1&topic=top1");
	});
	it("every 'New chat here' handler uses it and none pushes Home", () => {
		for (const f of ["scope-page", "subject-page", "subject-panel"]) {
			const src = readFileSync(`components/study/${f}.tsx`, "utf8");
			const body = src.slice(src.indexOf("const newChatHere"), src.indexOf("const newChatHere") + 400);
			assert.match(body, /workspaceChatHref\(/, f);
			assert.doesNotMatch(body, /router\.push\("\/"\)/, f);
		}
	});
	it("Today has no legacy new-chat button", () => {
		assert.doesNotMatch(readFileSync("components/today/today-screen.tsx", "utf8"), /today-new-chat/);
	});
	it("composer is an enabled, editable textbox", () => {
		const html = render(<Composer busy={false} value="" onChange={() => {}} onSend={() => {}} canSend={false} onStop={() => {}} placeholder="Ask" /> as React.ReactElement);
		const box = parseHTML(`<html><body>${html}</body></html>`).document.querySelector('[role="textbox"]')!;
		assert.ok(box);
		assert.notEqual(box.getAttribute("contenteditable"), "false");
		assert.equal(box.hasAttribute("disabled"), false);
		assert.notEqual(box.getAttribute("aria-disabled"), "true");
	});
});
