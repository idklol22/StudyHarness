import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	axisLock,
	createWheelRouterState,
	normalizeWheelDelta,
	pickHorizontalIndex,
	pickHorizontalTarget,
	routeHorizontalWheel,
	rowPageScroll,
	type ScrollableRect,
	type WheelRouterState,
} from "../src/core/wheel-router.ts";
import type { WorkspaceLayout } from "../src/core/workspace.ts";
import { mountWheelWorkspace, type WheelFixture } from "./helpers/wheel-workspace-fixture.tsx";

const box = (id: string, scrollLeft: number, scrollWidth = 1000, clientWidth = 200): ScrollableRect => ({
	id,
	rect: { left: 0, top: 0, right: 500, bottom: 400 },
	scrollLeft,
	scrollWidth,
	clientWidth,
});

const pointer = { x: 100, y: 100 };
const fresh = (axis: WheelRouterState["axis"] = "x"): WheelRouterState => ({ axis, carryX: 0, carryY: 0 });

describe("axisLock — 2:1 and 4px thresholds", () => {
	it("locks x at exactly 4 px and at exactly 2:1", () => {
		assert.equal(axisLock(4, 0, fresh("none")), "x");
		assert.equal(axisLock(8, 4, fresh("none")), "x");
		assert.equal(axisLock(-6, 1, fresh("none")), "x");
	});

	it("does not lock x just below 4 px or just below 2:1", () => {
		assert.equal(axisLock(3, 0, fresh("none")), "none");
		assert.equal(axisLock(7, 4, fresh("none")), "none"); // 7 < 2*4
		assert.equal(axisLock(3.9, 0, fresh("none")), "none");
	});

	it("locks y at exactly 4 px / 2:1 but not just below", () => {
		assert.equal(axisLock(0, 4, fresh("none")), "y");
		assert.equal(axisLock(2, 8, fresh("none")), "y");
		assert.equal(axisLock(4, 7, fresh("none")), "none"); // 7 < 2*4
		assert.equal(axisLock(0, 3, fresh("none")), "none");
	});

	it("keeps the current axis for sub-threshold / ambiguous deltas", () => {
		assert.equal(axisLock(1, 1, fresh("x")), "x");
		assert.equal(axisLock(1, 1, fresh("y")), "y");
		assert.equal(axisLock(0, 0, fresh("none")), "none");
	});
});

describe("routeHorizontalWheel — target selection", () => {
	it("returns null for a y-locked gesture (native vertical scroll untouched)", () => {
		assert.equal(routeHorizontalWheel([box("reader", 0)], pointer, 12, fresh("y")), null);
	});

	it("an inner scroller wins while it has spare room, then chains to the row", () => {
		const inner = box("reader", 0); // 0 < 1000-200 = 800 spare to the right
		const forward = routeHorizontalWheel([inner], pointer, 10, fresh());
		assert.equal(forward?.targetId, "reader");

		const atEnd = routeHorizontalWheel([box("reader", 800)], pointer, 10, fresh());
		assert.equal(atEnd?.targetId, "row");
	});

	it("no candidate (title bar / gap / padding) routes to the row", () => {
		const routed = routeHorizontalWheel([], pointer, 10, fresh());
		assert.equal(routed?.targetId, "row");
	});

	it("a pointer outside every rect routes to the row", () => {
		const far: ScrollableRect = { ...box("reader", 0), rect: { left: 900, top: 900, right: 999, bottom: 999 } };
		const routed = routeHorizontalWheel([far], pointer, 10, fresh());
		assert.equal(routed?.targetId, "row");
	});

	it("negative delta at scrollLeft 0 chains to the row; spare room stays inner", () => {
		const start = routeHorizontalWheel([box("reader", 0)], pointer, -12, fresh());
		assert.equal(start?.targetId, "row");
		assert.equal(start?.dx, -12);

		const spare = routeHorizontalWheel([box("reader", 300)], pointer, -12, fresh());
		assert.equal(spare?.targetId, "reader");
	});

	it("takes the topmost eligible candidate (elementsFromPoint order)", () => {
		const under = box("under", 0);
		const above = box("above", 0);
		const routed = routeHorizontalWheel([above, under], pointer, 10, fresh());
		assert.equal(routed?.targetId, "above");
	});

	it("skips a candidate without spare room and uses the next one", () => {
		const atEnd = box("at-end", 800);
		const behind = box("behind", 100);
		const routed = routeHorizontalWheel([atEnd, behind], pointer, 10, fresh());
		assert.equal(routed?.targetId, "behind");
	});

	it("honours a custom row id", () => {
		const routed = routeHorizontalWheel([], pointer, 10, fresh(), "row-custom");
		assert.equal(routed?.targetId, "row-custom");
	});
});

describe("routeHorizontalWheel — carry", () => {
	it("accumulates carryX + deltaX across events and exposes the new carry", () => {
		const first = routeHorizontalWheel([], pointer, 10, fresh());
		assert.equal(first?.dx, 10);
		assert.equal(first?.state.carryX, 10);

		const second = routeHorizontalWheel([], pointer, 5, first!.state);
		assert.equal(second?.dx, 15);
		assert.equal(second?.state.carryX, 15);
	});

	it("carry resets when the caller starts a new target (zeroed carryX)", () => {
		const threaded = routeHorizontalWheel([], pointer, 10, fresh());
		const switched = routeHorizontalWheel([box("reader", 0)], pointer, 5, { ...threaded!.state, carryX: 0 });
		assert.equal(switched?.targetId, "reader");
		assert.equal(switched?.dx, 5);
		assert.equal(switched?.state.carryX, 5);
	});

	it("drops non-finite and zero deltas", () => {
		assert.equal(routeHorizontalWheel([], pointer, NaN, fresh()), null);
		assert.equal(routeHorizontalWheel([], pointer, Infinity, fresh()), null);
		assert.equal(routeHorizontalWheel([], pointer, 0, fresh()), null);
	});
});

describe("scroll amount helpers", () => {
	it("normalizes deltaMode: pixels, lines (×16), pages (×clientWidth)", () => {
		assert.equal(normalizeWheelDelta(9, 0, 800), 9);
		assert.equal(normalizeWheelDelta(2, 1, 800), 32);
		assert.equal(normalizeWheelDelta(1, 2, 800), 800);
		assert.equal(normalizeWheelDelta(NaN, 1, 800), 0);
	});

	it("keyboard paging is one window width, clamped to the row's bounds", () => {
		// row: scrollWidth 1000, clientWidth 200 → max scrollLeft 800; slot 240.
		assert.equal(rowPageScroll(0, 1000, 200, 240, 1), 240);
		assert.equal(rowPageScroll(700, 1000, 200, 240, 1), 800); // clamped at max
		assert.equal(rowPageScroll(300, 1000, 200, 240, -1), 60);
		assert.equal(rowPageScroll(10, 1000, 200, 240, -1), 0); // clamped at start
	});

	it("falls back to clientWidth when there is no measurable slot", () => {
		assert.equal(rowPageScroll(0, 1000, 200, 0, 1), 200);
		assert.equal(rowPageScroll(0, 100, 200, 500, 1), 0); // nothing to scroll
	});
});

describe("createWheelRouterState", () => {
	it("starts unlocked with no carry", () => {
		assert.deepEqual(createWheelRouterState(), { axis: "none", carryX: 0, carryY: 0 });
	});
});

describe("gesture boundary — the axis latch is released on idle", () => {
	it("an idle-equivalent reset drops an x latch: ambiguous noise is not claimed", () => {
		const locked = axisLock(20, 0, createWheelRouterState());
		assert.equal(locked, "x", "a clear horizontal swipe locks x");

		// This is exactly what the 180 ms idle timeout now writes.
		const afterIdle: WheelRouterState = { axis: "none", carryX: 0, carryY: 0 };
		assert.equal(axisLock(5, 8, afterIdle), "none", "no stale x remains");
		const committed: WheelRouterState = { ...afterIdle, axis: axisLock(5, 8, afterIdle) };
		assert.equal(routeHorizontalWheel([box("reader", 0)], pointer, 5, committed), null,
			"a mostly-vertical noisy delta leaves native vertical scroll alone");
	});

	it("a clear horizontal swipe still claims after idle, while an x lock stays locked within the gesture", () => {
		const afterIdle = createWheelRouterState();
		const axis = axisLock(20, 8, afterIdle);
		assert.equal(axis, "x");
		assert.equal(routeHorizontalWheel([box("reader", 0)], pointer, 20, { ...afterIdle, axis })?.targetId, "reader");

		const carrying: WheelRouterState = { axis: "x", carryX: 10, carryY: 0 };
		assert.equal(axisLock(5, 8, carrying), "x", "within-gesture locking is untouched");
		assert.equal(routeHorizontalWheel([box("reader", 0)], pointer, 5, carrying)?.dx, 15);
	});
});

describe("pickHorizontalIndex — resolve the element, not a duplicate-prone id", () => {
	it("picks the topmost eligible candidate even when two readers share an id", () => {
		const above = box("reader-pages", 0);
		const under = box("reader-pages", 0);
		assert.equal(pickHorizontalIndex([above, under], pointer, 10), 0, "topmost same-id box wins");
		assert.equal(pickHorizontalTarget([above, under], pointer, 10), "reader-pages");
	});

	it("skips a same-id box at its edge and uses the next eligible one", () => {
		const atEnd = box("reader-pages", 800);
		const behind = box("reader-pages", 100);
		assert.equal(pickHorizontalIndex([atEnd, behind], pointer, 10), 1);
	});

	it("returns -1 for the row when nothing is eligible", () => {
		assert.equal(pickHorizontalIndex([], pointer, 10), -1);
		assert.equal(pickHorizontalIndex([box("reader", 800)], pointer, 10), -1);
	});
});

// ── Mounted DOM wiring ───────────────────────────────────────────────────────
// The pure helpers cannot catch a missing host listener, a stray window
// listener, a wrong preventDefault, or an rAF that never applies. These mount
// the real Workspace and dispatch the same events the shell does.
const fixtureLayout = (): WorkspaceLayout => ({
	columns: [{ id: "col-a", width: 480, windows: ["chat:a"], slots: [["chat:a"]] }],
	floating: {}, focusedId: "chat:a", collapsed: {},
});

function swipeBox(f: WheelFixture, id: string, scrollLeft = 0): HTMLElement {
	const element = f.dom.document.createElement("div");
	element.setAttribute("data-swipe-x", id);
	element.setAttribute("data-cw", "200");
	element.setAttribute("data-sw", "1000");
	element.setAttribute("data-sl", String(scrollLeft));
	element.setAttribute("data-rect", "0,0,400,300");
	f.dom.document.body.append(element);
	return element;
}

async function withFixture(run: (f: WheelFixture) => Promise<void>): Promise<void> {
	const fixture = await mountWheelWorkspace(fixtureLayout());
	try { await run(fixture); }
	finally { await fixture.dispose(); }
}

describe("Workspace mounted wheel wiring", () => {
	it("binds one non-passive listener on the host, prevents default only when routed, and applies carry in one rAF", async () => {
		await withFixture(async (f) => {
			f.setPointStack([]); // title bar / gap → row
			const first = f.wheel({ deltaX: 12, deltaY: 0 });
			assert.equal(first.defaultPrevented, true);
			assert.equal(f.rafPending, 1, "one pending frame for the gesture");
			const second = f.wheel({ deltaX: 8, deltaY: 0 });
			assert.equal(second.defaultPrevented, true);
			assert.equal(f.rafPending, 1, "the second event replaces the pending amount, not the frame");
			assert.equal(f.area.scrollLeft, 0, "nothing applied before the frame");
			f.flushRaf();
			assert.equal(f.area.scrollLeft, 20, "carryX + deltaX applied together");
			assert.equal(f.rafPending, 0);

			// The listener lives on the host, never on window.
			const onWindow = new f.dom.window.Event("wheel", { bubbles: true, cancelable: true });
			Object.assign(onWindow, { deltaX: 20, deltaY: 0 });
			window.dispatchEvent(onWindow);
			assert.equal(onWindow.defaultPrevented, false);
			assert.equal(f.rafPending, 0);
		});
	});

	it("normalizes line-mode deltas at the host", async () => {
		await withFixture(async (f) => {
			f.setPointStack([]);
			f.wheel({ deltaX: 2, deltaMode: 1 }); // 2 lines × 16 px
			f.flushRaf();
			assert.equal(f.area.scrollLeft, 32);
		});
	});

	it("passes ctrl/meta zoom and modal-owned wheels through untouched", async () => {
		await withFixture(async (f) => {
			const reader = swipeBox(f, "reader-pages");
			f.setPointStack([reader]);
			assert.equal(f.wheel({ deltaX: 20, ctrlKey: true }).defaultPrevented, false, "reader zoom owns Ctrl+wheel");
			assert.equal(f.wheel({ deltaX: 20, metaKey: true }).defaultPrevented, false, "reader zoom owns Meta+wheel");
			assert.equal(f.rafPending, 0);
			assert.equal(reader.scrollLeft, 0);

			const dialog = f.dom.document.createElement("div");
			dialog.setAttribute("role", "dialog");
			const child = f.dom.document.createElement("button");
			dialog.append(child);
			f.dom.document.body.append(dialog);
			f.setPointStack([child]);
			assert.equal(f.wheel({ deltaX: 20 }).defaultPrevented, false, "a modal over the workspace owns the wheel");
			assert.equal(f.rafPending, 0);
		});
	});

	it("scrolls the topmost of two same-id readers and chains to the row at its edge", async () => {
		await withFixture(async (f) => {
			const under = swipeBox(f, "reader-pages");
			const above = swipeBox(f, "reader-pages");
			f.setPointStack([above, under]);
			assert.equal(f.wheel({ deltaX: 10 }).defaultPrevented, true);
			f.flushRaf();
			assert.equal(above.scrollLeft, 10, "the topmost matching element is scrolled");
			assert.equal(under.scrollLeft, 0, "the bottom-most same-id reader is untouched");
			assert.equal(f.area.scrollLeft, 0);

			above.setAttribute("data-sl", "800"); // scrollWidth 1000 - clientWidth 200
			f.setPointStack([above]);
			f.wheel({ deltaX: 10 });
			f.flushRaf();
			assert.equal(above.scrollLeft, 800);
			assert.equal(f.area.scrollLeft, 10, "the row takes over at the inner edge");
		});
	});

	it("releases the axis on idle so a later mostly-vertical scroll is not swallowed", async () => {
		await withFixture(async (f) => {
			const reader = swipeBox(f, "reader-pages");
			f.setPointStack([]);
			assert.equal(f.wheel({ deltaX: 20 }).defaultPrevented, true, "first gesture locks x");
			f.flushRaf();
			await f.settleIdle(); // the 180 ms gesture boundary

			f.setPointStack([reader]);
			const noisy = f.wheel({ deltaX: 5, deltaY: 8 });
			assert.equal(noisy.defaultPrevented, false, "a stale x latch no longer captures vertical noise");
			assert.equal(f.rafPending, 0);
			assert.equal(reader.scrollLeft, 0);

			const clear = f.wheel({ deltaX: 20, deltaY: 8 });
			assert.equal(clear.defaultPrevented, true, "a clear horizontal swipe still routes after idle");
			f.flushRaf();
			assert.equal(reader.scrollLeft, 20);
		});
	});

	it("removes the listener and cancels the pending frame on unmount", async () => {
		const f = await mountWheelWorkspace(fixtureLayout());
		const host = f.host;
		try {
			f.setPointStack([]);
			assert.equal(f.wheel({ deltaX: 20 }).defaultPrevented, true);
			assert.equal(f.rafPending, 1);
		} finally { await f.dispose(); }
		assert.ok(f.cancellations >= 1, "pending rAF was cancelled");
		f.flushRaf();
		assert.equal(f.area.scrollLeft, 0, "the cancelled frame never applied");

		const after = new f.dom.window.Event("wheel", { bubbles: true, cancelable: true });
		Object.assign(after, { deltaX: 20, deltaY: 0 });
		host.dispatchEvent(after);
		assert.equal(after.defaultPrevented, false, "host listener removed on unmount");
	});

	it("dispatches mod+alt+pagedown/pageup to page the row by one clamped slot width", async () => {
		await withFixture(async (f) => {
			f.fireKey("ws-scroll-next");
			assert.equal(f.area.scrollLeft, 240, "one measured 240 px slot");
			f.area.setAttribute("data-sl", "1500");
			f.fireKey("ws-scroll-next");
			assert.equal(f.area.scrollLeft, 1600, "clamped to scrollWidth - clientWidth");
			f.fireKey("ws-scroll-prev");
			assert.equal(f.area.scrollLeft, 1360);
		});
	});
});
