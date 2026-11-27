/**
 * T118 — picture widgets: pure helpers, dynamic layout ids and the two API
 * routes. The routes run against a temporary LH_DATA_DIR (set before import so
 * config.ts resolves the widgets folder there).
 *
 * The edit-mode render assertion mounts the real WidgetRail: tsx uses the
 * classic JSX transform (React must be a resolvable global) and cannot load
 * CSS modules, so a node:module hook stubs them with a class-name proxy.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
	IMAGE_EXTENSIONS,
	isImageName,
	isSafePictureName,
	nameFromPictureWidgetId,
	pictureLabel,
	pictureMime,
	pictureSizeFromAspect,
	pictureWidgetId,
} from "../src/core/today/widget-pictures.ts";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_LAYOUT_STORAGE_KEY,
	readWidgetLayout,
	registerPictureWidgets,
	widgetLayoutReducer,
	widgetMetas,
	type WidgetId,
	type WidgetLayoutState,
} from "../src/core/today/widget-layout.ts";

const component = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const railCss = readFileSync(new URL("../components/today/widget-rail.module.css", import.meta.url), "utf8");

describe("picture helpers", () => {
	it("accepts every image extension, case-insensitively", () => {
		assert.deepEqual([...IMAGE_EXTENSIONS], ["png", "jpg", "jpeg", "gif", "webp"]);
		for (const ext of IMAGE_EXTENSIONS) {
			assert.equal(isImageName(`photo.${ext}`), true, ext);
			assert.equal(isImageName(`photo.${ext.toUpperCase()}`), true, ext.toUpperCase());
			assert.equal(isSafePictureName(`photo.${ext}`), true, ext);
		}
	});

	it("rejects non-images, paths, traversal, control characters and dot names", () => {
		for (const name of ["a.txt", "a.svg", "a", "a.", ".png", "", "a/b.png", "a\\b.png", "../a.png", "..", ".", "a\u0000b.png", "a%2Fb.png"]) {
			assert.equal(isImageName(name), false, `isImageName(${name})`);
			assert.equal(isSafePictureName(name), false, `isSafePictureName(${name})`);
		}
		assert.equal(isSafePictureName("my photo.png"), true, "spaces stay legal");
		assert.equal(isSafePictureName("two..dots.png"), false, "dot-dot is refused in depth");
		assert.equal(isSafePictureName("100%.png"), true, "a literal percent is a legal filename");
	});

	it("round-trips picture ids without validating the embedded name", () => {
		const name = "a photo (1).png";
		assert.equal(pictureWidgetId(name), "pic:" + name);
		assert.equal(nameFromPictureWidgetId(pictureWidgetId(name)), name);
		assert.equal(nameFromPictureWidgetId("readiness"), null);
		assert.equal(nameFromPictureWidgetId("pic:"), "");
	});

	it("uses a strict 1.6 aspect threshold", () => {
		assert.equal(pictureSizeFromAspect(16, 10), "sq", "1.6 exactly is square");
		assert.equal(pictureSizeFromAspect(1.6, 1), "sq", "1.6 exactly is square");
		assert.equal(pictureSizeFromAspect(161, 100), "wide");
		assert.equal(pictureSizeFromAspect(100, 161), "sq");
		assert.equal(pictureSizeFromAspect(0, 0), "sq", "bad geometry is square");
		assert.equal(pictureSizeFromAspect(NaN, 10), "sq");
	});

	it("maps extensions to MIME types and returns null for non-images", () => {
		assert.equal(pictureMime("photo.png"), "image/png");
		assert.equal(pictureMime("photo.jpg"), "image/jpeg");
		assert.equal(pictureMime("photo.JPEG"), "image/jpeg");
		assert.equal(pictureMime("anim.gif"), "image/gif");
		assert.equal(pictureMime("photo.webp"), "image/webp");
		assert.equal(pictureMime("notes.txt"), null);
	});

	it("labels names and truncates long ones with an ellipsis", () => {
		assert.equal(pictureLabel("my_photo.png"), "my photo");
		assert.equal(pictureLabel("  two__spaces .gif "), "two spaces");
		assert.equal(pictureLabel("a".repeat(30) + ".png"), "a".repeat(26) + "…");
		assert.equal(pictureLabel("short.png"), "short");
	});
});

/* Dynamic metas are client-registered; the static registry never changes. */
const PICTURE_IDS: WidgetId[] = ["pic:photo.png", "pic:anim.gif"];
registerPictureWidgets(PICTURE_IDS.map((id) => ({
	id,
	label: id.slice(4),
	preview: "Picture: " + id.slice(4),
	allowedSizes: ["sq", "wide", "big"] as const,
	defaultSize: "sq" as const,
	defaultPage: "more" as const,
	testId: "widget-pic:" + id.slice(4),
})));

function assertEveryIdOnce(state: WidgetLayoutState): void {
	const ids = [...state.pages.study, ...state.pages.more, ...state.hidden];
	const metas = widgetMetas();
	assert.equal(ids.length, metas.length, "every meta appears exactly once");
	assert.equal(new Set(ids).size, metas.length, "no duplicates");
	assert.deepEqual([...ids].sort(), metas.map((meta) => meta.id).sort());
}

describe("layout with dynamic picture ids", () => {
	it("toggle, reorder and resize keep every static and picture id exactly once", () => {
		let state: WidgetLayoutState = DEFAULT_WIDGET_LAYOUT;
		for (const id of PICTURE_IDS) {
			state = widgetLayoutReducer(state, { type: "toggle", id });
			assert.equal(state.pages.more.includes(id), true, "pictures default to More");
			assertEveryIdOnce(state);
		}
		state = widgetLayoutReducer(state, { type: "reorder", id: PICTURE_IDS[0]!, page: "more", before: "date" });
		assert.equal(state.pages.more.indexOf(PICTURE_IDS[0]!), state.pages.more.indexOf("date") - 1);
		assertEveryIdOnce(state);

		state = widgetLayoutReducer(state, { type: "resize", id: PICTURE_IDS[1]!, size: "wide" });
		assert.equal(state.sizes[PICTURE_IDS[1]!], "wide");
		assertEveryIdOnce(state);

		const off = widgetLayoutReducer(state, { type: "toggle", id: PICTURE_IDS[0]! });
		assert.equal(off.hidden.includes(PICTURE_IDS[0]!), true);
		assertEveryIdOnce(off);
	});

	it("repairs duplicates and keeps valid pic ids when reading storage", () => {
		const state = readWidgetLayout(JSON.stringify({
			page: 1,
			pages: {
				study: ["readiness", "readiness"],
				more: ["pic:photo.png", "date", "pic:photo.png", "pic:../bad.png"],
			},
			hidden: ["pic:anim.gif", "pic:anim.gif", "focus"],
			sizes: { "pic:photo.png": "wide", "pic:anim.gif": "huge" },
		}));
		assert.deepEqual(state.pages.study, ["readiness"]);
		assert.deepEqual(state.pages.more, ["pic:photo.png", "date"], "unsafe pic id dropped, duplicate collapsed");
		assert.equal(state.hidden.filter((id) => id === "pic:anim.gif").length, 1);
		assert.equal(state.hidden.includes("pic:../bad.png" as WidgetId), false);
		assert.equal(state.sizes["pic:photo.png"], "wide");
		assert.equal(state.sizes["pic:anim.gif"], "sq", "invalid picture size falls back to sq");
		assertEveryIdOnce(state);
	});

	it("loads old stored layouts that contain no pictures", () => {
		const state = readWidgetLayout(JSON.stringify(DEFAULT_WIDGET_LAYOUT));
		assert.deepEqual(state.pages.study, DEFAULT_WIDGET_LAYOUT.pages.study);
		assert.deepEqual(state.pages.more, DEFAULT_WIDGET_LAYOUT.pages.more);
		for (const id of PICTURE_IDS) assert.equal(state.hidden.includes(id), true, "new pictures start hidden");
		assertEveryIdOnce(state);
	});
});

/* ── Routes against a temporary data directory ───────────────────────────── */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pictures-"));
process.env.LH_DATA_DIR = dataDir;
const { GET: listPictures } = await import("../app/api/today/widget-pictures/route.ts");
const { GET: getPicture } = await import("../app/api/today/widget-pictures/[...name]/route.ts");
const widgetsDir = path.join(dataDir, "widgets");
fs.mkdirSync(widgetsDir, { recursive: true });
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
fs.writeFileSync(path.join(widgetsDir, "photo.png"), PNG);
fs.writeFileSync(path.join(widgetsDir, "anim.gif"), new Uint8Array([71, 73, 70, 56, 57, 97]));
fs.writeFileSync(path.join(widgetsDir, "notes.txt"), "not an image");
fs.writeFileSync(path.join(widgetsDir, ".hidden.png"), PNG); // dot files are skipped
// `sub/../bad.png` escapes the widgets folder back into the data dir.
fs.mkdirSync(path.join(dataDir, "sub"), { recursive: true });
fs.writeFileSync(path.join(dataDir, "sub", "..", "bad.png"), PNG);

const fileRequest = (name: string[]): Promise<Response> =>
	getPicture(new Request("http://localhost/api/today/widget-pictures/" + name.join("/")), {
		params: Promise.resolve({ name }),
	});

describe("widget-pictures routes", () => {
	it("lists only sorted, dot-free image files", async () => {
		const res = await listPictures();
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { pictures: ["anim.gif", "photo.png"] });
	});

	it("streams an image with the right headers", async () => {
		const res = await fileRequest(["photo.png"]);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-type"), "image/png");
		assert.equal(res.headers.get("cache-control"), "private, max-age=3600");
		assert.equal(res.headers.get("x-content-type-options"), "nosniff");
		assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG);
	});

	it("rejects traversal, encoded traversal, non-images and missing files", async () => {
		for (const name of [["notes.txt"], ["..", "photo.png"], ["..%2Fphoto.png"], ["%2e%2e%2fphoto.png"], ["missing.png"]]) {
			const res = await fileRequest(name);
			assert.equal(res.status, 404, name.join("/"));
			assert.deepEqual(await res.json(), { error: "Unknown picture." });
		}
	});

	it("returns an empty list when the folder is missing", async () => {
		fs.rmSync(widgetsDir, { recursive: true, force: true });
		const list = await listPictures();
		assert.equal(list.status, 200);
		assert.deepEqual(await list.json(), { pictures: [] });
		const file = await fileRequest(["photo.png"]);
		assert.equal(file.status, 404);
	});
});

describe("picture source wiring", () => {
	it("lazily loads images behind an IntersectionObserver", () => {
		assert.match(component, /pictureWidgetId/);
		assert.match(component, /pictureSizeFromAspect/);
		assert.match(component, /IntersectionObserver/);
		assert.match(component, /loading="lazy"/);
		assert.match(component, /lh\.widget\.picTint\./);
	});

	it("defines the picture and tint classes in the local module only", () => {
		assert.match(railCss, /\.pictureImg\s*\{/);
		assert.match(railCss, /\.badge\.tintButton\s*\{/);
		assert.match(railCss, /\.picture\s*\{/);
	});
});

/* ── Render assertion: a picture tile in Edit mode ───────────────────────── */
// CSS modules cannot be loaded by tsx; stub each class with its own key name.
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

const { WidgetRail } = await import("../components/today/widget-rail.tsx");
const { createRoot } = await import("react-dom/client");
const { parseHTML } = await import("linkedom");

/** Mount the real rail with one picture on More, then flip it into Edit mode. */
describe("picture tile in Edit mode", () => {
	it("hides the tint toggle but keeps the size/remove/resize badges reachable", async () => {
		const dom = parseHTML("<!doctype html><html><body></body></html>");
		const storage = new Map<string, string>([[WIDGET_LAYOUT_STORAGE_KEY, JSON.stringify({
			page: 1,
			pages: {
				study: [...DEFAULT_WIDGET_LAYOUT.pages.study],
				more: [...DEFAULT_WIDGET_LAYOUT.pages.more, "pic:photo.png"],
			},
			hidden: [...DEFAULT_WIDGET_LAYOUT.hidden],
			sizes: {},
		})]]);
		const localStorage = {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => { storage.set(key, String(value)); },
			removeItem: (key: string) => { storage.delete(key); },
		};
		Object.assign(dom.window, {
			localStorage,
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout,
			setInterval: globalThis.setInterval,
			clearInterval: globalThis.clearInterval,
		});
		const originalFetch = globalThis.fetch;
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			Node: dom.window.Node,
			localStorage,
			IS_REACT_ACT_ENVIRONMENT: true,
			// The list fetch is irrelevant here; a silent failure is the safe path.
			fetch: async () => { throw new Error("offline"); },
		});

		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		const widgets = {
			readiness: null, cardsDue: null, nextExam: null, continue: null, leastRead: null,
		};
		try {
			await act(async () => {
				root.render(React.createElement(WidgetRail, { date: "2026-11-27", widgets, width: 320 }));
			});
			await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });

			const tile = () => dom.document.querySelector<HTMLElement>('[data-testid="widget-pic:photo.png"]');
			const tint = () => tile()?.querySelector('[aria-label^="Tint "]');
			assert.ok(tile(), "the persisted picture tile renders");
			assert.ok(tint(), "outside Edit mode the tint toggle is present");

			await act(async () => {
				dom.document.querySelector('[data-testid="widget-edit"]')!
					.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });

			assert.equal(tint(), null, "Edit mode hides the tint toggle so it cannot cover the size badge");
			for (const badge of ["remove", "size", "resize"]) {
				const control = tile()?.querySelector(`[data-widget-badge="${badge}"]`);
				assert.ok(control, `the ${badge} badge stays reachable in Edit mode`);
				assert.equal(control!.getAttribute("data-widget-badge"), badge);
			}
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
			globalThis.fetch = originalFetch;
		}
	});
});
