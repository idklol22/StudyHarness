import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canNestFollowUp, sideThreadDepth, threadPillTitle } from "../src/core/side-chat.ts";
import {
	parseSideWindowState, serializeSideWindowState, sideWindowsStorageKey,
	type SideWindowState,
} from "../src/core/side-thread-windows.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const thread = (id: string, parentThreadId?: string): SideChatThread => ({
	id, anchor: { messageId: "m", partId: "m-t0", blockIndex: 0, blockText: "passage" },
	open: true, createdAt: "", messages: [], ...(parentThreadId ? { parentThreadId } : {}),
});

describe("threadPillTitle", () => {
	it("caps the label at 28 characters including the ellipsis", () => {
		const long = threadPillTitle("Why does the derivative use a limit as the step shrinks toward zero and not just a very small number?");
		assert.ok(long.length <= 28, long);
		assert.match(long, /…$/);
		assert.equal(threadPillTitle("Why h→0?"), "Why h→0?");
		assert.equal(threadPillTitle("  one   line\n two "), "one line two");
	});
});

describe("nested thread depth", () => {
	const threads = [thread("root"), thread("child", "root"), thread("grandchild", "child"), thread("broken", "gone")];

	it("walks the parent chain and stops at a broken link", () => {
		assert.equal(sideThreadDepth("root", threads), 1);
		assert.equal(sideThreadDepth("child", threads), 2);
		assert.equal(sideThreadDepth("grandchild", threads), 3);
		assert.equal(sideThreadDepth("broken", threads), 2, "missing parent still counts one level");
		assert.equal(sideThreadDepth("unknown", threads), 1);
	});

	it("does not loop forever on a cycle", () => {
		const cyclic = [thread("a", "b"), thread("b", "a")];
		assert.equal(sideThreadDepth("a", cyclic), 2);
		assert.equal(sideThreadDepth("b", cyclic), 2);
	});

	it("allows nesting only below depth three", () => {
		assert.equal(canNestFollowUp("root", threads), true);
		assert.equal(canNestFollowUp("child", threads), true);
		assert.equal(canNestFollowUp("grandchild", threads), false);
	});
});

describe("side window localStorage state", () => {
	const state: SideWindowState = {
		windows: {
			side_a: { frame: { x: 10, y: 20, width: 416, height: 300 }, collapsed: false },
			side_b: { frame: { x: 42, y: 52, width: 416, height: 300 }, collapsed: true },
		},
		focusedThreadId: "side_a",
		arranged: true,
		previousFrames: { side_a: { x: 8, y: 8, width: 416, height: 400 } },
	};

	it("uses a per-chat storage key", () => {
		assert.equal(sideWindowsStorageKey("chat_1"), "lh:side-windows:chat_1");
	});

	it("round-trips valid windows and drops unknown ids and junk frames", () => {
		const parsed = parseSideWindowState(serializeSideWindowState(state), ["side_a"]);
		assert.deepEqual(parsed, {
			windows: { side_a: { frame: { x: 10, y: 20, width: 416, height: 300 }, collapsed: false } },
			focusedThreadId: "side_a", arranged: true,
			previousFrames: { side_a: { x: 8, y: 8, width: 416, height: 400 } },
		});
	});

	it("drops junk entries, NaN frames and dangling focus targets", () => {
		const raw = {
			windows: {
				side_a: { frame: { x: 1, y: 2, width: 3, height: 4 }, collapsed: "yes" },
				side_b: { frame: { x: NaN, y: 2, width: 3, height: 4 }, collapsed: false },
				"bad id!": { frame: { x: 1, y: 2, width: 3, height: 4 }, collapsed: false },
				side_c: "not an entry",
			},
			focusedThreadId: "side_b",
			arranged: "yes",
			previousFrames: { side_a: { x: NaN, y: 0, width: 0, height: 0 }, side_b: { x: 1, y: 2, width: 3, height: 4 } },
		};
		assert.deepEqual(parseSideWindowState(raw), {
			windows: { side_a: { frame: { x: 1, y: 2, width: 3, height: 4 }, collapsed: false } },
			focusedThreadId: null, arranged: false,
		});
	});

	it("returns null for corrupt or non-state values", () => {
		assert.equal(parseSideWindowState("not json"), null);
		assert.equal(parseSideWindowState("[]"), null);
		assert.equal(parseSideWindowState(null), null);
	});
});
