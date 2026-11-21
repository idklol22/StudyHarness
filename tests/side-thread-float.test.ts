import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clampFrame, initialFollowUpFrame } from "../src/core/follow-up-frame.ts";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "../src/core/workspace.ts";
import { arrangeFrames, cascadeFrame, clampDragged, fitSideThreadFrame, fitResizableSideThreadFrame, placeSideThread, resizeSideThread, SIDE_THREAD_WIDTH, type SideThreadResizeEdge, type SideThreadFrame } from "../components/side-thread-float.ts";

const viewport = { width: 1400, height: 900 };

describe("placeSideThread", () => {
	it("sits right above a composer anchor at its exact width", () => {
		const p = placeSideThread({ kind: "composer", rect: { left: 492, right: 1196, top: 790, bottom: 845 }, viewport, contentHeight: 300 });
		assert.deepEqual(p.style, { left: 492, width: 704, bottom: 900 - 790 + 8 });
		assert.equal(p.maxHeight, Math.min(0.6 * 900, 790 - 8 - 8));
	});

	it("opens below a passage, and flips above when the content no longer fits below", () => {
		const rect = { left: 900, right: 1300, top: 520, bottom: 545 };
		const small = placeSideThread({ kind: "rect", rect, viewport, contentHeight: 200 });
		assert.equal(small.style.top, 545 + 4);
		assert.equal(small.style.width, SIDE_THREAD_WIDTH);
		const grown = placeSideThread({ kind: "rect", rect, viewport, contentHeight: 500 });
		assert.equal(grown.style.top, undefined);
		assert.equal(grown.style.bottom, 900 - 520 + 4);
	});

	it("keeps a narrow window's popover inside it", () => {
		const p = placeSideThread({ kind: "rect", rect: { left: 10, right: 50, top: 100, bottom: 120 }, viewport: { width: 300, height: 900 }, contentHeight: 100 });
		assert.equal(p.style.width, 300 - 16);
	});
});

describe("clampDragged", () => {
	it("is the identity — a workspace-owned frame is persisted exactly as dropped", () => {
		for (const at of [{ x: -50, y: -20 }, { x: 1300, y: 800 }, { x: 200, y: 150 }]) {
			assert.deepEqual(clampDragged(at, { width: 416, height: 300 }, viewport), at);
		}
	});
});

describe("native traffic-light corner", () => {
	const desktop = { ...viewport, trafficLights: { width: 92, height: 60 } };
	it("no longer displaces a placed frame, even over the native corner", () => {
		assert.deepEqual(clampDragged({ x: 80, y: 10 }, { width: 416, height: 300 }, desktop), { x: 80, y: 10 });
		assert.deepEqual(clampDragged({ x: 8, y: 50 }, { width: 416, height: 300 }, desktop), { x: 8, y: 50 });
	});
	it("keeps the T29 one-time opening clamp in core intact", () => {
		const vp = { width: 1400, height: 900, trafficLights: { width: 92, height: 60 } };
		const atOpen = initialFollowUpFrame({ left: 8, right: 40, top: 12, bottom: 28 }, vp);
		assert.ok(atOpen.x >= 92 || atOpen.y >= 60, "the one-time opening still avoids the native corner");
		assert.deepEqual(clampFrame(atOpen, vp), atOpen);
	});
	it("fitSideThreadFrame bounds height but passes the position through", () => {
		for (const zoom of [0.8, 1, 1.5, 2]) {
			const vp = { width: 350, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const width of [200, 334]) for (const height of [160, 900]) for (const x of [-50, 8, 80, 300]) for (const y of [-10, 8, 50, 280]) {
				const frame = fitSideThreadFrame({ x, y, height }, width, vp);
				assert.equal(frame.x, x);
				assert.equal(frame.y, y);
				assert.ok(frame.height >= 0 && frame.height <= vp.height, `height ${frame.height}`);
			}
		}
	});
});

describe("eight-edge/corner resizing", () => {
	const frame = { x: 400, y: 300, width: 600, height: 300 };
	it("keeps the opposite edge fixed for every handle", () => {
		for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as SideThreadResizeEdge[]) {
			const next = resizeSideThread(frame, edge, { x: 40, y: 30 }, viewport);
			assert.equal(next.x, edge.includes("w") ? 440 : 400, edge);
			assert.equal(next.y, edge.includes("n") ? 330 : 300, edge);
			assert.equal(next.width, edge.includes("w") ? 560 : edge.includes("e") ? 640 : 600, edge);
			assert.equal(next.height, edge.includes("n") ? 270 : edge.includes("s") ? 330 : 300, edge);
		}
	});
	it("stops at 200x120 with no viewport cap or 416px minimum", () => {
		assert.equal(resizeSideThread(frame, "e", { x: -2000, y: 0 }, viewport).width, MIN_WINDOW_WIDTH);
		const west = resizeSideThread(frame, "w", { x: 2000, y: 0 }, viewport);
		assert.equal(west.width, MIN_WINDOW_WIDTH); assert.equal(west.x + west.width, frame.x + frame.width);
		assert.equal(resizeSideThread(frame, "s", { x: 0, y: -2000 }, viewport).height, MIN_WINDOW_HEIGHT);
		assert.equal(resizeSideThread(frame, "s", { x: 0, y: 2000 }, viewport).height, 2300, "past the viewport bottom");
		assert.equal(resizeSideThread(frame, "n", { x: 0, y: 2000 }, viewport).height, MIN_WINDOW_HEIGHT);
		assert.equal(resizeSideThread({ ...frame, height: 100 }, "e", { x: 100, y: 0 }, viewport).height, MIN_WINDOW_HEIGHT, "the floor applies even to a horizontal change");
		const tiny = fitResizableSideThreadFrame(frame, { width: 300, height: 100 });
		assert.equal(tiny.width, 600); assert.equal(tiny.height, 300, "a small viewport never shrinks a chosen size");
	});
	it("keeps all eight handles finite and at least 200x120 at extreme pointers", () => {
		for (const zoom of [0.5, 0.8, 1, 1.5, 2]) for (const windowWidth of [300, 800, 1400]) {
			const vp = { width: windowWidth, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as SideThreadResizeEdge[]) for (const travel of [{ x: -5000, y: -5000 }, { x: 5000, y: 5000 }]) {
				const next = resizeSideThread(frame, edge, travel, vp);
				assert.ok(next.width >= MIN_WINDOW_WIDTH);
				assert.ok(next.height >= MIN_WINDOW_HEIGHT);
				assert.equal(Number.isFinite(next.x) && Number.isFinite(next.y), true);
				assert.equal(edge.includes("w") ? next.x + next.width : next.x, edge.includes("w") ? frame.x + frame.width : frame.x);
				assert.equal(edge.includes("n") ? next.y + next.height : next.y, edge.includes("n") ? frame.y + frame.height : frame.y);
			}
		}
	});
	it("keeps a chosen width on subsequent drag/fit operations", () => {
		const wide = resizeSideThread(frame, "w", { x: -250, y: 0 }, viewport);
		assert.equal(wide.width, 850);
		assert.equal(fitResizableSideThreadFrame({ ...wide, x: 700 }, viewport).width, 850);
	});
});

describe("follow-up cascade", () => {
	const from: SideThreadFrame = { x: 100, y: 100, width: 416, height: 300 };
	it("offsets +32/+32 and keeps the frame as-is past the viewport", () => {
		assert.deepEqual(cascadeFrame(from, viewport), { x: 132, y: 132, width: 416, height: 300 });
		const corner = cascadeFrame({ x: 1350, y: 850, width: 416, height: 300 }, viewport);
		assert.deepEqual(corner, { x: 1382, y: 882, width: 416, height: 300 });
	});
	it("steps 16px below 640px", () => {
		assert.deepEqual(cascadeFrame(from, { width: 600, height: 900 }), { x: 116, y: 116, width: 416, height: 300 });
		assert.deepEqual(cascadeFrame(from, viewport, 8), { x: 108, y: 108, width: 416, height: 300 });
	});
});

describe("arrange follow-up windows", () => {
	const frame = (): SideThreadFrame => ({ x: 0, y: 0, width: 416, height: 300 });
	it("fills the right 60% band with a single window", () => {
		const [one] = arrangeFrames([frame()], viewport);
		const bandLeft = Math.round(viewport.width * 0.4);
		assert.deepEqual(one, { x: bandLeft + 8, y: 8, width: viewport.width - bandLeft - 16, height: viewport.height - 16 });
	});
	it("uses three columns, two rows and 8px gaps for four windows", () => {
		const frames = arrangeFrames([frame(), frame(), frame(), frame()], viewport);
		const bandLeft = Math.round(viewport.width * 0.4);
		const cellWidth = (viewport.width - bandLeft - 4 * 8) / 3;
		const cellHeight = (viewport.height - 3 * 8) / 2;
		assert.deepEqual(frames.map((f) => f.x), [bandLeft + 8, bandLeft + 16 + cellWidth, bandLeft + 24 + 2 * cellWidth, bandLeft + 8]);
		assert.deepEqual(frames.map((f) => f.y), [8, 8, 8, 8 + cellHeight + 8]);
		for (const f of frames) { assert.equal(f.width, cellWidth); assert.equal(f.height, cellHeight); }
	});
	it("uses one column below 640px", () => {
		const narrow = { width: 600, height: 900 };
		const frames = arrangeFrames([frame(), frame()], narrow);
		const bandLeft = Math.round(narrow.width * 0.4);
		assert.equal(frames[0]!.x, bandLeft + 8);
		assert.equal(frames[1]!.x, frames[0]!.x);
		assert.ok(frames[1]!.y > frames[0]!.y);
		assert.equal(frames[0]!.width, narrow.width - bandLeft - 16);
	});
});
