import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptySideThreadManager, sideThreadReducer as reduce, sideWindowStateOf, type SideThreadManagerState } from "../components/use-side-thread.ts";
import type { SideThreadFrame } from "../components/side-thread-float.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const anchor = { kind: "composer" as const };
const viewport = { width: 1400, height: 900 };
const frameA: SideThreadFrame = { x: 100, y: 100, width: 416, height: 300 };
const frameB: SideThreadFrame = { x: 132, y: 132, width: 416, height: 300 };
const thread: SideChatThread = { id: "side_lesson", anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "Explanation" },
	open: true, createdAt: "2026-11-05T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-05T00:00:01Z" }] };
const other: SideChatThread = { ...thread, id: "side_next", anchor: { ...thread.anchor, messageId: "next" }, messages: [] };
const open = (entry: SideChatThread = thread, frame: SideThreadFrame = frameA) => reduce(emptySideThreadManager,
	{ type: "open", segmentId: entry.anchor.messageId, anchor, thread: entry, threadId: entry.id, frame });
const windowOf = (manager: SideThreadManagerState, id = thread.id) => manager.windows[id]!;

describe("multi-window side companion", () => {
	it("opens the existing segment conversation, never a new selection-specific thread", () => {
		const first = open();
		assert.equal(windowOf(first).threadId, "side_lesson");
		assert.equal(windowOf(first).messages.length, 1);
		assert.equal(first.focusedThreadId, "side_lesson");
		const docked = reduce(first, { type: "mode", mode: "panel" });
		assert.equal(windowOf(docked).mode, "panel", "mode is mirrored onto every window for SideThreadBody");
		const quoted = reduce(docked, { type: "open", segmentId: "lesson", anchor, passage: { text: "Selected words", sourceMessageId: "lesson" }, threadId: thread.id });
		assert.equal(windowOf(quoted).mode, "panel");
		assert.equal(windowOf(quoted).messages, windowOf(first).messages);
		assert.equal(windowOf(quoted).pendingPassage?.text, "Selected words");
	});

	it("re-open focuses an existing window instead of making a second one", () => {
		let state = open();
		state = reduce(state, { type: "open", segmentId: "next", anchor, thread: other, threadId: other.id, frame: frameB });
		assert.deepEqual(Object.keys(state.windows), [thread.id, other.id]);
		assert.equal(state.focusedThreadId, other.id);
		state = reduce(state, { type: "focus", threadId: thread.id });
		assert.equal(state.focusedThreadId, thread.id);
		state = reduce(state, { type: "open", segmentId: "lesson", anchor, threadId: thread.id, frame: frameA });
		assert.deepEqual(Object.keys(state.windows), [thread.id, other.id]);
		assert.equal(state.focusedThreadId, thread.id);
	});

	it("keeps a newly selected passage through reconnects until that question is accepted", () => {
		const passage = { text: "For the next question", sourceMessageId: "lesson" };
		let state = reduce(open(), { type: "open", segmentId: "lesson", anchor, passage, threadId: thread.id });
		state = reduce(state, { type: "snapshot", thread, answering: true, text: "An earlier answer" });
		state = reduce(state, { type: "text", threadId: thread.id, text: "An earlier answer continues" });
		assert.deepEqual(windowOf(state).pendingPassage, passage);
		state = reduce(state, { type: "accepted", threadId: thread.id });
		assert.equal(windowOf(state).pendingPassage, undefined);
	});

	it("uses replacement text snapshots, not appended duplicate deltas", () => {
		let state = reduce(open(), { type: "start", threadId: thread.id });
		state = reduce(state, { type: "text", threadId: thread.id, text: "One" });
		state = reduce(state, { type: "text", threadId: thread.id, text: "One sentence." });
		assert.equal(windowOf(state).streamText, "One sentence.");
		assert.equal(windowOf(state).answering, true);
	});

	it("never lets a detached stream overwrite a different or closed window", () => {
		const next = reduce(open(), { type: "open", segmentId: "next", anchor, thread: other, threadId: other.id, frame: frameB });
		const stale = reduce(next, { type: "text", threadId: thread.id, text: "STALE" });
		assert.equal(windowOf(stale, other.id), windowOf(next, other.id), "only the addressed window changes");
		assert.equal(windowOf(stale).streamText, "STALE");
		assert.equal(windowOf(reduce(next, { type: "done", thread }), other.id), windowOf(next, other.id));
		const closed = reduce(next, { type: "close-window", threadId: thread.id });
		assert.equal(reduce(closed, { type: "text", threadId: thread.id, text: "STALE" }), closed);
	});

	it("collapse/uncollapse keeps messages and draft identity; close preserves durable history", () => {
		const opened = open();
		const collapsed = reduce(opened, { type: "collapse", threadId: thread.id });
		assert.equal(collapsed.collapsed[thread.id], true);
		assert.equal(windowOf(collapsed).messages, windowOf(opened).messages, "drafts are keyed by threadId outside the reducer");
		assert.equal(windowOf(collapsed).answering, windowOf(opened).answering);
		const restored = reduce(collapsed, { type: "uncollapse", threadId: thread.id });
		assert.equal(restored.collapsed[thread.id], false);
		assert.equal(windowOf(restored).messages, windowOf(opened).messages);
		const closed = reduce(restored, { type: "close-window", threadId: thread.id });
		assert.equal(closed.windows[thread.id], undefined);
		const reopened = reduce(closed, { type: "open", segmentId: "lesson", anchor, thread, threadId: thread.id });
		assert.deepEqual(windowOf(reopened).messages, thread.messages);
	});

	it("arrange toggle restores the prior cascade", () => {
		let state = reduce(open(), { type: "open", segmentId: "next", anchor, thread: other, threadId: other.id, frame: frameB });
		const before = { ...state.frames };
		state = reduce(state, { type: "arrange-toggle", viewport });
		assert.equal(state.arranged, true);
		assert.deepEqual(state.previousFrames, before);
		assert.notDeepEqual(state.frames, before);
		assert.ok(Object.values(state.frames).every((f) => f.x >= Math.round(viewport.width * 0.4)));
		state = reduce(state, { type: "arrange-toggle", viewport });
		assert.equal(state.arranged, false);
		assert.deepEqual(state.frames, before);
		assert.equal(state.previousFrames, undefined);
		// New windows opened while arranged are re-tiled too.
		const arranged = reduce(reduce(emptySideThreadManager, { type: "open", segmentId: "lesson", anchor, thread, threadId: thread.id, frame: frameA }),
			{ type: "arrange-toggle", viewport });
		const added = reduce(arranged, { type: "open", segmentId: "next", anchor, thread: other, threadId: other.id, frame: frameB, viewport });
		assert.ok(Object.values(added.frames).every((f) => f.x >= Math.round(viewport.width * 0.4)));
	});

	it("Escape-style collapse only affects the focused window", () => {
		let state = reduce(open(), { type: "open", segmentId: "next", anchor, thread: other, threadId: other.id, frame: frameB });
		state = reduce(state, { type: "focus", threadId: other.id });
		state = reduce(state, { type: "collapse", threadId: state.focusedThreadId! });
		assert.equal(state.collapsed[other.id], true);
		assert.equal(state.collapsed[thread.id], false, "the unfocused window stays open");
		assert.equal(state.focusedThreadId, other.id, "the pill keeps focus so it can be restored");
	});

	it("serializes only view state", () => {
		const state = reduce(open(), { type: "collapse", threadId: thread.id });
		assert.deepEqual(sideWindowStateOf(state), {
			windows: { side_lesson: { frame: frameA, collapsed: true } },
			focusedThreadId: "side_lesson", arranged: false,
		});
	});
});
