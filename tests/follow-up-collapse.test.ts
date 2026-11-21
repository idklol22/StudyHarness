/** T51 — collapse is a placement-free view flag; unread is an ephemeral per-window
 *  flag. Pure seams only: the workspace layout helpers and the side-thread reducer. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertWorkspaceInvariant, emptyWorkspaceLayout, parseWorkspaceLayout, serializeWorkspaceLayout,
	setWindowCollapsed, workspaceReducer, type Frame, type WorkspaceLayout,
} from "../src/core/index.ts";
import { emptySideThreadManager, sideThreadReducer as reduce, type SideThreadManagerState } from "../components/use-side-thread.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const frameA: Frame = { x: 12, y: 34, width: 420, height: 300 };
const frameB: Frame = { x: 520, y: 78, width: 380, height: 260 };

function twoFloats(): WorkspaceLayout {
	let layout = workspaceReducer(emptyWorkspaceLayout(), { type: "undock", id: "followup:a", frame: frameA });
	layout = workspaceReducer(layout, { type: "undock", id: "followup:b", frame: frameB });
	return workspaceReducer(layout, { type: "focus", id: "followup:a" });
}

function dockedLayout(): WorkspaceLayout {
	return workspaceReducer(emptyWorkspaceLayout(), { type: "dock", id: "followup:a", edge: "right", width: 360 });
}

function tabbedLayout(): WorkspaceLayout {
	let layout = workspaceReducer(dockedLayout(), { type: "stack", id: "followup:b", ontoId: "followup:a" });
	return workspaceReducer(layout, { type: "focusTab", id: "followup:b" });
}

describe("setWindowCollapsed", () => {
	it("flips only collapsed on a floating layout and survives a round trip", () => {
		const base = twoFloats();
		const next = setWindowCollapsed(base, "followup:a", true);
		assert.notEqual(next, base);
		assert.deepEqual(next.floating, base.floating);
		assert.deepEqual(next.columns, base.columns);
		assert.equal(next.focusedId, base.focusedId);
		assert.deepEqual(next.activeTab, base.activeTab);
		assert.deepEqual(next.collapsed, { "followup:a": true });

		const parsed = parseWorkspaceLayout(serializeWorkspaceLayout(next));
		assert.ok(parsed);
		assert.deepEqual(parsed.floating, base.floating);
		assert.deepEqual(parsed.columns, base.columns);
		assert.equal(parsed.focusedId, base.focusedId);
		assert.equal(parsed.collapsed["followup:a"], true);

		const restored = setWindowCollapsed(next, "followup:a", false);
		assert.deepEqual(restored.floating, base.floating);
		assert.equal(restored.focusedId, base.focusedId);
		assert.equal(restored.collapsed["followup:a"], false);
	});

	it("keeps a single docked slot, its width and its focus intact", () => {
		const base = dockedLayout();
		const next = setWindowCollapsed(base, "followup:a", true);
		assert.deepEqual(next.columns, base.columns);
		assert.equal(next.columns.length, 1);
		assert.deepEqual(next.columns[0]!.slots, [["followup:a"]]);
		assert.equal(next.columns[0]!.width, 360);
		assert.deepEqual(next.floating, base.floating);
		assert.equal(next.focusedId, base.focusedId);
		assert.deepEqual(next.activeTab, base.activeTab);
		assert.equal(next.collapsed["followup:a"], true);

		const parsed = parseWorkspaceLayout(serializeWorkspaceLayout(next));
		assert.ok(parsed);
		assert.deepEqual(parsed.columns, base.columns);
		assert.equal(parsed.collapsed["followup:a"], true);
	});

	it("keeps a tabbed slot and its active tab intact", () => {
		const base = tabbedLayout();
		assert.deepEqual(base.activeTab, { "followup:a": "followup:b" });
		const next = setWindowCollapsed(base, "followup:b", true);
		assert.deepEqual(next.columns, base.columns);
		assert.deepEqual(next.activeTab, base.activeTab);
		assert.equal(next.focusedId, base.focusedId);
		assert.deepEqual(next.floating, base.floating);
		assert.equal(next.collapsed["followup:b"], true);

		const parsed = parseWorkspaceLayout(serializeWorkspaceLayout(next));
		assert.ok(parsed);
		assert.deepEqual(parsed.columns, base.columns);
		assert.deepEqual(parsed.activeTab, base.activeTab);
		assert.equal(parsed.collapsed["followup:b"], true);
	});

	it("holds the workspace invariant through a collapse/restore sequence", () => {
		let layout = workspaceReducer(emptyWorkspaceLayout(), { type: "undock", id: "followup:a", frame: frameA });
		layout = workspaceReducer(layout, { type: "dock", id: "followup:b", edge: "right", width: 360 });
		for (const collapsed of [true, false, true, false]) {
			layout = setWindowCollapsed(layout, "followup:a", collapsed);
			assertWorkspaceInvariant(layout);
		}
		layout = workspaceReducer(layout, { type: "close", id: "followup:b" });
		assertWorkspaceInvariant(layout);
		layout = setWindowCollapsed(layout, "followup:a", true);
		assertWorkspaceInvariant(layout);
	});
});

const anchor = { kind: "composer" as const };

function thread(id: string, segmentId: string, withReply = false): SideChatThread {
	return {
		id,
		anchor: { messageId: segmentId, partId: `${segmentId}-t0`, blockIndex: 0, blockText: "Explanation" },
		open: true,
		createdAt: "2026-11-21T00:00:00Z",
		messages: [
			{ id: `${id}-ask`, role: "user", text: `Question ${id}`, at: "2026-11-21T00:00:01Z" },
			...(withReply ? [{ id: `${id}-reply`, role: "assistant" as const, text: "An answer", at: "2026-11-21T00:00:02Z" }] : []),
		],
	};
}

function openThread(state: SideThreadManagerState, id: string, withReply = false): SideThreadManagerState {
	const segmentId = `seg_${id}`;
	return reduce(state, { type: "open", segmentId, anchor, thread: thread(id, segmentId, withReply), threadId: id });
}

describe("side-thread unread flag", () => {
	it("collapse keeps frames and starts unread false", () => {
		let state = openThread(emptySideThreadManager, "a");
		state = reduce(state, { type: "frame", threadId: "a", frame: frameA });
		const frames = state.frames;
		const collapsed = reduce(state, { type: "collapse", threadId: "a" });
		assert.deepEqual(collapsed.frames, frames);
		assert.equal(collapsed.collapsed["a"], true);
		assert.equal(collapsed.windows["a"]!.unread, false);
	});

	it("text and done set unread once on a collapsed, unfocused thread", () => {
		let state = reduce(openThread(emptySideThreadManager, "a"), { type: "collapse", threadId: "a" });
		state = openThread(state, "b"); // b now holds focus
		state = reduce(state, { type: "text", threadId: "a", text: "partial" });
		assert.equal(state.windows["a"]!.unread, true);
		assert.equal(state.windows["b"]!.unread, false);
		state = reduce(state, { type: "text", threadId: "a", text: "more" });
		assert.equal(state.windows["a"]!.unread, true);
		state = reduce(state, { type: "done", thread: thread("a", "seg_a", true) });
		assert.equal(state.windows["a"]!.unread, true);

		let doneOnly = reduce(openThread(emptySideThreadManager, "a"), { type: "collapse", threadId: "a" });
		doneOnly = openThread(doneOnly, "b");
		doneOnly = reduce(doneOnly, { type: "done", thread: thread("a", "seg_a", true) });
		assert.equal(doneOnly.windows["a"]!.unread, true);
	});

	it("does not mark an open or still-focused collapsed thread unread", () => {
		let state = openThread(emptySideThreadManager, "a");
		state = reduce(state, { type: "text", threadId: "a", text: "..." });
		assert.equal(state.windows["a"]!.unread, false);
		state = reduce(state, { type: "collapse", threadId: "a" });
		state = reduce(state, { type: "done", thread: thread("a", "seg_a", true) });
		assert.equal(state.windows["a"]!.unread, false, "a collapsed window keeps focus until another is focused");
	});

	it("focus, uncollapse and open clear it; other threads' replies do not", () => {
		let state = reduce(openThread(emptySideThreadManager, "a"), { type: "collapse", threadId: "a" });
		state = openThread(state, "b");
		state = reduce(state, { type: "text", threadId: "a", text: "answer" });
		assert.equal(state.windows["a"]!.unread, true);
		state = reduce(state, { type: "text", threadId: "b", text: "b's own reply" });
		assert.equal(state.windows["a"]!.unread, true, "a reply to b never clears a's dot");
		state = reduce(state, { type: "focus", threadId: "a" });
		assert.equal(state.windows["a"]!.unread, false);

		let restored = reduce(openThread(emptySideThreadManager, "a"), { type: "collapse", threadId: "a" });
		restored = openThread(restored, "b");
		restored = reduce(restored, { type: "done", thread: thread("a", "seg_a", true) });
		assert.equal(restored.windows["a"]!.unread, true);
		restored = reduce(restored, { type: "uncollapse", threadId: "a" });
		assert.equal(restored.windows["a"]!.unread, false);

		let reopened = reduce(openThread(emptySideThreadManager, "a"), { type: "collapse", threadId: "a" });
		reopened = openThread(reopened, "b");
		reopened = reduce(reopened, { type: "done", thread: thread("a", "seg_a", true) });
		assert.equal(reopened.windows["a"]!.unread, true);
		reopened = openThread(reopened, "a");
		assert.equal(reopened.windows["a"]!.unread, false);
	});

	it("closing one collapsed window leaves the other collapsed windows intact", () => {
		let state = openThread(emptySideThreadManager, "a");
		state = openThread(state, "b");
		state = openThread(state, "c");
		state = reduce(state, { type: "collapse", threadId: "a" });
		state = reduce(state, { type: "collapse", threadId: "b" });
		state = reduce(state, { type: "text", threadId: "a", text: "reply a" });
		assert.equal(state.windows["a"]!.unread, true);
		const frameB = state.frames["b"];
		const next = reduce(state, { type: "close-window", threadId: "a" });
		assert.equal(next.windows["a"], undefined);
		assert.equal(next.collapsed["a"], undefined);
		assert.equal(next.collapsed["b"], true);
		assert.equal(next.windows["b"]!.unread, false);
		assert.deepEqual(next.frames["b"], frameB);
		assert.deepEqual(Object.keys(next.windows), ["b", "c"]);
	});
});
