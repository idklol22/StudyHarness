/** The Files-panel divider is a WAI-ARIA separator: it must be focusable,
 *  announce its value and respond to the arrow keys like the pointer drag. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { FilesPanelState } from "../components/study-space/files-panel.tsx";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module", shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { FilesPanel } = await import("../components/study-space/files-panel.tsx");

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
	value: dom.window.navigator, configurable: true, writable: true,
});

const library = { subjects: [], files: [], materials: [] } as never;
const base: FilesPanelState = {
	width: 280, collapsed: false, query: "", loading: false, narrow: false,
	onQueryChange: () => undefined, onToggleCollapsed: () => undefined,
	onResize: () => undefined, onResetWidth: () => undefined, onClose: () => undefined,
	onNewNote: () => undefined,
};

function keyEvent(key: string): Event {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: key });
	return event;
}

it("the files separator is focusable, valued and resized with arrow keys", async () => {
	const widths: number[] = [];
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => {
			root.render(<FilesPanel library={library} state={{ ...base, onResize: (w) => widths.push(w) }} onOpenFile={() => undefined} />);
		});
		const divider = dom.document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize files panel"]')!;
		assert.ok(divider);
		assert.equal(divider.getAttribute("tabindex"), "0");
		assert.equal(divider.getAttribute("aria-valuemin"), "220");
		assert.equal(divider.getAttribute("aria-valuemax"), "360");
		assert.equal(divider.getAttribute("aria-valuenow"), "280");

		await act(async () => {
			divider.dispatchEvent(keyEvent("ArrowRight"));
			divider.dispatchEvent(keyEvent("ArrowLeft"));
		});
		assert.deepEqual(widths, [290, 270]);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});
