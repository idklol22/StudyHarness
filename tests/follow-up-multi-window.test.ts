/** T50 — every follow-up window is independent. Pure seams only: the registry
 *  helpers, the side-thread reducer and the layout serializer. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	followupRegistryIds, followupRenderableIds, parseSideWindowState, serializeSideWindowState,
	type FollowupWindowRef,
} from "../src/core/index.ts";
import { emptySideThreadManager, sideThreadReducer as reduce, sideWindowStateOf, type SideThreadManagerState } from "../components/use-side-thread.ts";
import type { SideThreadFrame } from "../components/side-thread-float.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const anchor = { kind: "composer" as const };
const viewport = { width: 1400, height: 900 };
const parentFrame: SideThreadFrame = { x: 100, y: 100, width: 380, height: 260 };
const siblingFrame: SideThreadFrame = { x: 520, y: 140, width: 380, height: 260 };
const parentModel = { provider: "openai", id: "gpt-4o" };

const thread = (id: string, segmentId: string, extra: Partial<SideChatThread> = {}): SideChatThread => ({
	id,
	anchor: { messageId: segmentId, partId: `${segmentId}-t0`, blockIndex: 0, blockText: "Explanation" },
	open: true,
	createdAt: "2026-11-21T00:00:00Z",
	messages: [{ id: `${id}-ask`, role: "user", text: `Question ${id}`, at: "2026-11-21T00:00:01Z" }],
	...extra,
});

const parent = thread("side_lesson", "lesson", { model: parentModel });
const sibling = thread("side_next", "next");
const child = thread("side_child", "lesson", { parentThreadId: parent.id, model: { provider: "anthropic", id: "claude" } });

function threeWindows(): SideThreadManagerState {
	let state = reduce(emptySideThreadManager, { type: "open", segmentId: "lesson", anchor, thread: parent, threadId: parent.id, frame: parentFrame });
	state = reduce(state, { type: "open", segmentId: "next", anchor, thread: sibling, threadId: sibling.id, frame: siblingFrame });
	return reduce(state, { type: "open", segmentId: "lesson", anchor, threadId: child.id, parentThreadId: parent.id,
		passage: { text: "Selected words", sourceMessageId: "lesson", parentThreadId: parent.id }, viewport });
}

describe("follow-up registry seam", () => {
	it("keeps a collapsed id in the registry, drops it from renderable ids, and dedupes both", () => {
		const refs: FollowupWindowRef[] = [
			{ threadId: "a" },
			{ threadId: "b", collapsed: true, parentThreadId: "a" },
			{ threadId: "a" },
			{ threadId: "c", collapsed: false },
		];
		assert.deepEqual(followupRegistryIds(refs), ["followup:a", "followup:b", "followup:c"]);
		assert.deepEqual(followupRenderableIds(refs), ["followup:a", "followup:c"]);
		assert.deepEqual(followupRegistryIds([]), []);
		assert.deepEqual(followupRenderableIds([]), []);
	});
});

describe("independent follow-up windows", () => {
	it("opens two segments plus a nested child with distinct ids, keeping the parent frame and model", () => {
		const state = threeWindows();
		assert.deepEqual(Object.keys(state.windows), [parent.id, sibling.id, child.id]);
		assert.equal(new Set(Object.keys(state.windows)).size, 3);
		assert.equal(state.focusedThreadId, child.id);
		assert.equal(state.windows[child.id]!.parentThreadId, parent.id);
		assert.deepEqual(state.frames[parent.id], parentFrame);
		assert.deepEqual(state.frames[sibling.id], siblingFrame);
		assert.equal(state.frames[child.id], undefined, "a child never inherits its parent's frame");
		assert.deepEqual(state.windows[parent.id]!.model, parentModel, "the parent's model pick is untouched");
	});

	it("focuses an existing window on a second selection of the same segment without opening a duplicate", () => {
		let state = reduce(emptySideThreadManager, { type: "open", segmentId: "lesson", anchor, thread: parent, threadId: parent.id, frame: parentFrame });
		state = reduce(state, { type: "open", segmentId: "next", anchor, thread: sibling, threadId: sibling.id, frame: siblingFrame });
		state = reduce(state, { type: "focus", threadId: sibling.id });
		const messages = state.windows[parent.id]!.messages;
		state = reduce(state, { type: "open", segmentId: "lesson", anchor, threadId: parent.id, viewport });
		assert.deepEqual(Object.keys(state.windows), [parent.id, sibling.id]);
		assert.equal(Object.keys(state.windows).length, 2);
		assert.equal(state.focusedThreadId, parent.id);
		assert.deepEqual(state.frames[parent.id], parentFrame, "the re-focused window stays where it was");
		assert.equal(state.windows[parent.id]!.messages, messages);
	});

	it("collapses only one window; siblings, their frames and the nested link stay intact", () => {
		const opened = threeWindows();
		const childWindow = opened.windows[child.id]!;
		const frames = { ...opened.frames };
		const state = reduce(opened, { type: "collapse", threadId: sibling.id });
		assert.equal(state.collapsed[sibling.id], true);
		assert.equal(state.collapsed[parent.id], false);
		assert.equal(state.collapsed[child.id], false);
		assert.deepEqual(state.frames, frames);
		assert.equal(state.windows[parent.id], opened.windows[parent.id]);
		assert.equal(state.windows[child.id], childWindow);
		assert.equal(state.windows[child.id]!.parentThreadId, parent.id);
		assert.deepEqual(Object.keys(state.windows), [parent.id, sibling.id, child.id]);
	});

	it("round-trips three windows through the side-window serializer", () => {
		const state = threeWindows();
		const saved = sideWindowStateOf(state);
		assert.deepEqual(Object.keys(saved.windows), [parent.id, sibling.id, child.id]);
		const parsed = parseSideWindowState(serializeSideWindowState(saved));
		assert.ok(parsed);
		assert.deepEqual(Object.keys(parsed.windows), [parent.id, sibling.id, child.id]);
		for (const id of [parent.id, sibling.id, child.id]) assert.deepEqual(parsed.windows[id]!.frame, saved.windows[id]!.frame);
		assert.equal(parsed.focusedThreadId, child.id);
	});
});
