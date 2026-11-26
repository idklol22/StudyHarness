/**
 * T99 — phone chat UI. Pure helpers run directly; the presentational view and
 * the rail render into a linkedom document with React `act` (the classic-JSX
 * shim + CSS-module load hook mirror tests/today-screen.test.tsx exactly).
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

const { countUnread } = await import("../src/core/phone/messages.ts");
const { pickAudioMime } = await import("../components/phone/voice-recorder.tsx");
const { PhoneView } = await import("../components/phone/phone-view.tsx");
const { AppRailView } = await import("../components/app-rail.tsx");
import type { MessageView } from "../src/core/phone/messages.ts";
import type { SubjectOption } from "../components/phone/phone-shared.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	self: dom.window,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const SHA = "a".repeat(64);
const SUBJECTS: SubjectOption[] = [{ id: "sub_1", name: "Physics", color: 210 }];

function message(over: Partial<MessageView> = {}): MessageView {
	return {
		id: "msg_1", subjectId: null, topicId: null, sender: "harness", text: "Hello",
		attachments: [], createdAt: "2026-11-27T10:00:00.000Z", updatedAt: "2026-11-27T10:00:00.000Z",
		deliveredAt: null, deletedAt: null, status: "sent", ...over,
	};
}

async function flush() {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}

/** Mount a component into linkedom and return a scoped queryable host. */
async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	await act(async () => { root.render(element); });
	await flush();
	return {
		host,
		cleanup: async () => { await act(async () => { root.unmount(); }); host.remove(); },
	};
}

async function renderView(props: Partial<React.ComponentProps<typeof PhoneView>> = {}) {
	const base = {
		messages: [], loading: false, error: null, configured: true,
		subject: null, subjects: SUBJECTS, onPickSubject: () => {}, onRetry: () => {},
		...props,
	};
	return mount(<PhoneView {...base} />);
}

/** linkedom has no KeyboardEvent constructor; a plain Event with `key` is enough. */
function escapeKey(): Event {
	const event = new dom.window.Event("keydown", { bubbles: true });
	Object.defineProperty(event, "key", { value: "Escape" });
	return event;
}

// ── Pure helpers ──────────────────────────────────────────────────────────────

it("countUnread ignores own, deleted and old messages; missing watermark counts all live planner rows", () => {
	const rows = [
		{ id: "p1", sender: "planner" as const, createdAt: "2026-11-27T10:00:00.000Z" },
		{ id: "p2", sender: "planner" as const, createdAt: "2026-11-27T11:00:00.000Z" },
		{ id: "h1", sender: "harness" as const, createdAt: "2026-11-27T12:00:00.000Z" },
		{ id: "d1", sender: "planner" as const, createdAt: "2026-11-27T13:00:00.000Z", deletedAt: "2026-11-27T14:00:00.000Z" },
	];
	assert.equal(countUnread(rows, "2026-11-27T10:30:00.000Z"), 1, "only the later planner row is unread");
	assert.equal(countUnread(rows, "2026-11-27T11:00:00.000Z"), 0, "same-stamp is not strictly newer");
	assert.equal(countUnread(rows, null), 2, "no watermark: both live planner rows count");
	assert.equal(countUnread(rows, "not-a-date"), 2, "an unparseable watermark counts every live planner row");
});

it("pickAudioMime respects capability order and returns null when none is supported", () => {
	assert.equal(pickAudioMime((mime) => mime === "audio/webm" || mime === "audio/mp4"), "audio/mp4");
	assert.equal(pickAudioMime((mime) => mime === "audio/webm"), "audio/webm");
	assert.equal(pickAudioMime(() => false), null);
});

// ── Presentational view ───────────────────────────────────────────────────────

it("aligns own bubbles right, phone bubbles left, and shows the right status label", async () => {
	// PhoneView receives newest-first rows and paints them oldest → newest,
	// so passing mine first makes the phone bubble render first.
	const { host, cleanup } = await renderView({
		messages: [
			message({ id: "mine", sender: "harness", text: "From me", status: "queued" }),
			message({ id: "theirs", sender: "planner", text: "From phone", status: "received" }),
		],
	});
	try {
		const bubbles = [...host.querySelectorAll('[data-testid="phone-bubble"]')];
		assert.equal(bubbles.length, 2);
		assert.match(bubbles[0]!.className, /mr-auto/, "phone bubble is left-aligned");
		assert.match(bubbles[0]!.className, /bg-card/);
		assert.match(bubbles[1]!.className, /ml-auto/, "own bubble is right-aligned");
		assert.match(bubbles[1]!.className, /bg-primary/);

		const statuses = [...host.querySelectorAll('[data-testid="phone-message"]')]
			.map((row) => row.querySelector(":scope > span:last-child")?.textContent?.trim());
		assert.match(statuses[0] ?? "", /^\d{2}:\d{2}$/, "phone bubble shows a local HH:MM time");
		assert.equal(statuses[1], "Queued", "own bubble shows its status label");
	} finally { await cleanup(); }
});

it("an image attachment opens the full-screen overlay and Esc closes it", async () => {
	const { host, cleanup } = await renderView({
		messages: [message({
			sender: "planner",
			attachments: [{ sha256: SHA, name: "pic.png", mime: "image/png", bytes: 3 }],
		})],
	});
	try {
		assert.equal(host.querySelector('[data-testid="phone-image-overlay"]'), null);
		await act(async () => {
			host.querySelector('[data-testid="phone-image"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		await flush();
		const overlay = host.querySelector('[data-testid="phone-image-overlay"]');
		assert.ok(overlay, "clicking the thumbnail opens the overlay");
		assert.match(overlay!.getAttribute("class") ?? "", /fixed inset-0 z-50/);
		// linkedom normalises inline-style whitespace/terminator.
		assert.equal(overlay!.getAttribute("style")?.replace(/\s/g, ""), "background:var(--lh-scrim)");
		assert.match(overlay!.querySelector("img")!.getAttribute("src") ?? "", new RegExp(`/api/phone/file/${SHA}`));
		await act(async () => { dom.window.dispatchEvent(escapeKey()); });
		await flush();
		assert.equal(host.querySelector('[data-testid="phone-image-overlay"]'), null, "Esc closes the overlay");
	} finally { await cleanup(); }
});

it("audio attachments point their player at /api/phone/file/<sha>", async () => {
	const { host, cleanup } = await renderView({
		messages: [message({
			sender: "planner",
			attachments: [{ sha256: SHA, name: "memo.webm", mime: "audio/webm", bytes: 10, durationSec: 12.4 }],
		})],
	});
	try {
		const audio = host.querySelector("audio")!;
		assert.equal(audio.getAttribute("src"), `/api/phone/file/${SHA}`);
		assert.equal(audio.getAttribute("preload"), "none");
	} finally { await cleanup(); }
});

it("the subject chip shows the selected label", async () => {
	const { host, cleanup } = await renderView({ subject: SUBJECTS[0]! });
	try {
		assert.equal(host.querySelector('[data-testid="subject-chip"]')!.textContent?.trim(), "Physics");
	} finally { await cleanup(); }
});

it("renders empty, error and unconfigured states", async () => {
	const empty = await renderView();
	try { assert.match(empty.host.querySelector('[data-testid="phone-thread"]')!.textContent ?? "", /No messages yet\. Say hello\./); }
	finally { await empty.cleanup(); }

	const error = await renderView({ error: "Couldn't load messages." });
	try {
		assert.match(error.host.querySelector('[data-testid="phone-thread"]')!.textContent ?? "", /Couldn't load messages\./);
		assert.equal(error.host.querySelector('[data-testid="phone-retry"]')!.textContent?.trim(), "Retry");
	} finally { await error.cleanup(); }

	const offline = await renderView({ configured: false });
	try {
		assert.match(offline.host.querySelector('[data-testid="phone-sync"]')!.textContent ?? "", /Offline/);
		assert.match(offline.host.querySelector('[data-testid="phone-thread"]')!.textContent ?? "", /Cloud sync isn't configured/);
	} finally { await offline.cleanup(); }
});

// ── Rail badge ────────────────────────────────────────────────────────────────

it("the rail shows the unread badge and an aria-label at 3, and hides it at 0", () => {
	// Static markup avoids next/link's client-only idle callbacks under linkedom.
	const railHtml = (unread: number) => renderToStaticMarkup(
		<AppRailView pathname="/" drawerOpen={false} onToggleDrawer={() => {}} phoneUnread={unread} />,
	);
	const withBadge = railHtml(3);
	assert.match(withBadge, /aria-label="Phone, 3 unread"/);
	assert.match(withBadge, /min-w-4 h-4[^"]*"[^>]*>3</, "the badge shows 3");
	const withoutBadge = railHtml(0);
	assert.match(withoutBadge, /aria-label="Phone, 0 unread"/);
	assert.doesNotMatch(withoutBadge, /bg-destructive/, "no badge at zero");
});
