/**
 * T74 — pure geometry and persisted state for the Today widget rail. No DOM,
 * no React: the scroller derives its page from a scroll offset and restores it
 * from localStorage, while T75 can grow the same state into an editor.
 */


import { isSafePictureName, nameFromPictureWidgetId } from "./widget-pictures.ts";

export type PageId = "study" | "more";
export type WidgetSize = "sq" | "wide" | "big";
/**
 * T118 — dynamic picture ids are `pic:<file name>`. The bracket accepts every
 * such id at the type level; the layout seam additionally validates the name.
 */
export type WidgetId =
	| "readiness"
	| "flashcards"
	| "nextExam"
	| "map"
	| "continue"
	| "leastRead"
	| "date"
	| "focus"
	| "pond"
	| "swirl"
	| "clouds"
	| "dino"
	| "notes"
	| "rain"
	| `pic:${string}`;

export type WidgetMeta = {
	id: WidgetId;
	label: string;
	preview: string;
	allowedSizes: WidgetSize[];
	defaultSize: WidgetSize;
	defaultPage: PageId;
	testId: string;
};

/** Metadata only; the component owns every renderer and value. */
export const WIDGET_REGISTRY: readonly WidgetMeta[] = [
	{ id: "readiness", label: "Readiness", preview: "Study readiness percentage", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "study", testId: "widget-readiness" },
	{ id: "flashcards", label: "Flashcards", preview: "Cards due count", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "study", testId: "widget-flashcards" },
	{ id: "nextExam", label: "Next exam", preview: "Countdown to the next exam", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "study", testId: "widget-exam" },
	{ id: "map", label: "Map", preview: "Miniature study map", allowedSizes: ["big", "wide", "sq"], defaultSize: "big", defaultPage: "study", testId: "widget-map" },
	{ id: "continue", label: "Continue", preview: "Resume the last read", allowedSizes: ["wide", "sq", "big"], defaultSize: "wide", defaultPage: "study", testId: "widget-continue" },
	{ id: "leastRead", label: "Least read", preview: "Least-read subject progress", allowedSizes: ["wide", "sq", "big"], defaultSize: "wide", defaultPage: "more", testId: "widget-least-read" },
	{ id: "date", label: "Date", preview: "Today's date", allowedSizes: ["sq", "wide"], defaultSize: "sq", defaultPage: "more", testId: "widget-date" },
	{ id: "focus", label: "Focus", preview: "Focus timer", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "more", testId: "widget-focus" },
	{ id: "pond", label: "Water clock", preview: "Live water with the time in glass", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-pond" },
	{ id: "swirl", label: "Swirl", preview: "A slow spiral", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "more", testId: "widget-swirl" },
	{ id: "clouds", label: "Clouds", preview: "Halftone clouds drifting", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-clouds" },
	{ id: "dino", label: "Dino game", preview: "Jump the cacti. Space or tap", allowedSizes: ["wide", "big"], defaultSize: "wide", defaultPage: "more", testId: "widget-dino" },
	{ id: "notes", label: "Notes", preview: "A scratchpad saved on this device", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-notes" },
	{ id: "rain", label: "Rain · this week", preview: "Rain intensity from this week's tasks", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "more", testId: "widget-rain" },
];

export type WidgetLayoutState = {
	page: 0 | 1;
	pages: { study: WidgetId[]; more: WidgetId[] };
	hidden: WidgetId[];
	sizes: Partial<Record<WidgetId, WidgetSize>>;
};

/** The T66 decorative tile is deliberately absent: it stays a fixed last item on More. */
export const DEFAULT_WIDGET_LAYOUT: WidgetLayoutState = {
	page: 0,
	pages: {
		study: ["readiness", "flashcards", "nextExam", "map", "continue"],
		more: ["leastRead", "date", "focus"],
	},
	hidden: ["pond", "swirl", "clouds", "dino", "notes", "rain"],
	sizes: {},
};

export const WIDGET_PAGE_GUTTER = 24;
export const WIDGET_LAYOUT_STORAGE_KEY = "lh.today.widgets.v1";

type Clamp = (value: number, min: number, max: number) => number;
const clamp: Clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** A real page is always > 0; 0/NaN from a headless DOM must not divide by zero. */
function safeWidth(pageWidth: number): number {
	return Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 1;
}

function safeGutter(gutter: number): number {
	return Number.isFinite(gutter) ? gutter : WIDGET_PAGE_GUTTER;
}

function safeCount(pageCount: number): number {
	return Number.isFinite(pageCount) && pageCount >= 1 ? Math.max(1, Math.floor(pageCount)) : 2;
}

/** Which page a scrollLeft belongs to: stride = one page plus the real gutter. */
export function widgetPageFromOffset(offset: number, pageWidth: number, pageCount = 2, gutter = WIDGET_PAGE_GUTTER): number {
	const stride = safeWidth(pageWidth) + safeGutter(gutter);
	const value = Number.isFinite(offset) ? offset : 0;
	return clamp(Math.round(value / stride), 0, safeCount(pageCount) - 1);
}

/** Exact scrollLeft for a page, including every gutter before it. */
export function widgetScrollOffset(page: number, pageWidth: number, gutter = WIDGET_PAGE_GUTTER): number {
	const stride = safeWidth(pageWidth) + safeGutter(gutter);
	const value = Number.isFinite(page) ? page : 0;
	return Math.max(0, value) * stride;
}

/** A mouse drag flips one page once it passes the threshold, clamped at both ends. */
export function widgetPageAfterDrag(startPage: number, deltaX: number, pageCount = 2, threshold = 40): number {
	const count = safeCount(pageCount);
	const start = clamp(Number.isFinite(startPage) ? Math.round(startPage) : 0, 0, count - 1);
	const limit = Number.isFinite(threshold) ? threshold : 40;
	const dx = Number.isFinite(deltaX) ? deltaX : 0;
	const flipped = start + (dx <= -limit ? 1 : dx >= limit ? -1 : 0);
	return clamp(flipped, 0, count - 1);
}

function defaults(): WidgetLayoutState {
	return {
		page: 0,
		pages: { study: [...DEFAULT_WIDGET_LAYOUT.pages.study], more: [...DEFAULT_WIDGET_LAYOUT.pages.more] },
		hidden: [...DEFAULT_WIDGET_LAYOUT.hidden],
		sizes: { ...DEFAULT_WIDGET_LAYOUT.sizes },
	};
}

const KNOWN_IDS = new Set<string>(WIDGET_REGISTRY.map((meta) => meta.id));
const META_BY_ID = new Map<WidgetId, WidgetMeta>(WIDGET_REGISTRY.map((meta) => [meta.id, meta]));

const PICTURE_SIZES: readonly WidgetSize[] = ["sq", "wide", "big"];

/** True only for a syntactically safe `pic:<name>` id. */
function isPictureWidgetId(id: string): boolean {
	const name = nameFromPictureWidgetId(id);
	return name !== null && isSafePictureName(name);
}

/** Client-only metas fetched from /api/today/widget-pictures. The static
 *  registry is never touched: WIDGET_REGISTRY stays the fourteen built-ins. */
const dynamicMetas = new Map<WidgetId, WidgetMeta>();

/** Merge the pictures the browser found on disk. Re-registering replaces metas. */
export function registerPictureWidgets(metas: readonly WidgetMeta[]): void {
	for (const meta of metas) {
		if (isPictureWidgetId(meta.id)) dynamicMetas.set(meta.id, meta);
	}
}

/** Static metas first, then registered pictures (edit picker / badges / ghost). */
export function widgetMetas(): readonly WidgetMeta[] {
	return [...WIDGET_REGISTRY, ...dynamicMetas.values()];
}

function metaFor(id: WidgetId): WidgetMeta | undefined {
	return META_BY_ID.get(id) ?? dynamicMetas.get(id);
}

function knownId(id: string): boolean {
	return KNOWN_IDS.has(id) || isPictureWidgetId(id);
}

function allowedSizesFor(id: WidgetId): readonly WidgetSize[] {
	return metaFor(id)?.allowedSizes ?? (isPictureWidgetId(id) ? PICTURE_SIZES : []);
}

function defaultSizeFor(id: WidgetId): WidgetSize {
	return metaFor(id)?.defaultSize ?? "sq";
}

/** Sizes a tile may use, including pictures registered after mount. */
export function widgetAllowedSizes(id: WidgetId): readonly WidgetSize[] {
	return allowedSizesFor(id);
}

function readIds(value: unknown): WidgetId[] {
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is WidgetId => typeof entry === "string" && knownId(entry));
}

function readPage(value: unknown): 0 | 1 {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return clamp(Math.round(value), 0, 1) as 0 | 1;
}

/** Corrupt, partial or unavailable storage always resolves to a usable layout. */
export function readWidgetLayout(raw: string | null): WidgetLayoutState {
	try {
		if (typeof raw !== "string") return defaults();
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults();
		const source = parsed as Partial<Record<keyof WidgetLayoutState, unknown>>;
		const rawPages = source.pages;
		const pages = rawPages && typeof rawPages === "object" && !Array.isArray(rawPages)
			? rawPages as Record<string, unknown>
			: {};

		const seen = new Set<WidgetId>();
		const firstOccurrences = (ids: WidgetId[]): WidgetId[] => ids.filter((id) => {
			if (seen.has(id)) return false;
			seen.add(id);
			return true;
		});

		const study = firstOccurrences(readIds(pages.study));
		const more = firstOccurrences(readIds(pages.more));
		const hidden = firstOccurrences(readIds(source.hidden));
		// Every registered widget belongs somewhere; anything unlisted is hidden.
		for (const meta of widgetMetas()) {
			if (seen.has(meta.id)) continue;
			hidden.push(meta.id);
			seen.add(meta.id);
		}

		const sizes: Partial<Record<WidgetId, WidgetSize>> = {};
		const rawSizes = source.sizes;
		if (rawSizes && typeof rawSizes === "object" && !Array.isArray(rawSizes)) {
			for (const [key, value] of Object.entries(rawSizes)) {
				if (!knownId(key)) continue;
				const id = key as WidgetId;
				const allowed = allowedSizesFor(id);
				sizes[id] = allowed.includes(value as WidgetSize) ? value as WidgetSize : defaultSizeFor(id);
			}
		}

		return { page: readPage(source.page), pages: { study, more }, hidden, sizes };
	} catch {
		return defaults();
	}
}

export function writeWidgetLayout(state: WidgetLayoutState): string {
	try {
		return JSON.stringify(state);
	} catch {
		return JSON.stringify(DEFAULT_WIDGET_LAYOUT);
	}
}

/* T75 — the editor's pure decisions. No DOM, no React, no persistence here. */

/**
 * Stored sizes are hints: an id may only ever use one of its allowed sizes.
 * An unregistered picture has no meta yet, but its three sizes are universal:
 * a persisted wide/big picture keeps its size until the rail loads its aspect.
 */
export function widgetSize(id: WidgetId, sizes: WidgetLayoutState["sizes"]): WidgetSize {
	const meta = metaFor(id);
	const fallback = defaultSizeFor(id);
	const stored = sizes?.[id];
	const allowed = meta ? meta.allowedSizes : (isPictureWidgetId(id) ? PICTURE_SIZES : []);
	return stored && allowed.includes(stored) ? stored : fallback;
}

export type WidgetLayoutAction =
	| { type: "setPage"; page: 0 | 1 }
	| { type: "toggle"; id: WidgetId; page?: PageId }
	| { type: "resize"; id: WidgetId; size: WidgetSize }
	| { type: "cycleSize"; id: WidgetId }
	| { type: "reorder"; id: WidgetId; page: PageId; before: WidgetId | null }
	| { type: "movePage"; id: WidgetId; page: PageId; before?: WidgetId | null };

/**
 * Rebuild the invariants before applying an action: unknown ids are gone,
 * duplicates keep only their first occurrence, and every registered widget
 * belongs to exactly one of study / more / hidden.
 */
function canonicalLayout(state: WidgetLayoutState): WidgetLayoutState {
	const seen = new Set<WidgetId>();
	const unique = (ids: readonly WidgetId[]): WidgetId[] => ids.filter((id) => {
		if (!knownId(id) || seen.has(id)) return false;
		seen.add(id);
		return true;
	});
	const study = unique(state.pages?.study ?? []);
	const more = unique(state.pages?.more ?? []);
	const hidden = unique(state.hidden ?? []);
	for (const meta of widgetMetas()) {
		if (seen.has(meta.id)) continue;
		hidden.push(meta.id);
		seen.add(meta.id);
	}
	const sizes: Partial<Record<WidgetId, WidgetSize>> = {};
	if (state.sizes && typeof state.sizes === "object") {
		for (const id of Object.keys(state.sizes) as WidgetId[]) {
			if (knownId(id)) sizes[id] = widgetSize(id, state.sizes);
		}
	}
	return { page: readPage(state.page), pages: { study, more }, hidden, sizes };
}

/** Atomic placement: remove id from *everywhere* first, then insert once. */
function placeWidget(
	base: WidgetLayoutState,
	id: WidgetId,
	page: PageId | null,
	before: WidgetId | null,
): WidgetLayoutState {
	const study = base.pages.study.filter((entry) => entry !== id);
	const more = base.pages.more.filter((entry) => entry !== id);
	const hidden = base.hidden.filter((entry) => entry !== id);
	if (page === null) {
		hidden.push(id);
	} else {
		const target = page === "study" ? study : more;
		const index = before && before !== id ? target.indexOf(before) : -1;
		if (index >= 0) target.splice(index, 0, id);
		else target.push(id);
	}
	return { ...base, pages: { study, more }, hidden };
}

/** Pure, atomic editor transitions; every result keeps each id exactly once. */
export function widgetLayoutReducer(state: WidgetLayoutState, action: WidgetLayoutAction): WidgetLayoutState {
	const base = canonicalLayout(state);
	switch (action.type) {
		case "setPage":
			return { ...base, page: readPage(action.page) };
		case "toggle": {
			if (base.hidden.includes(action.id)) {
				return placeWidget(base, action.id, action.page ?? metaFor(action.id)?.defaultPage ?? "study", null);
			}
			return placeWidget(base, action.id, null, null);
		}
		case "resize": {
			if (!allowedSizesFor(action.id).includes(action.size)) return base;
			return { ...base, sizes: { ...base.sizes, [action.id]: action.size } };
		}
		case "cycleSize": {
			const allowed = allowedSizesFor(action.id);
			if (allowed.length === 0) return base;
			const current = widgetSize(action.id, base.sizes);
			const index = allowed.indexOf(current);
			const size = allowed[(index + 1) % allowed.length] ?? defaultSizeFor(action.id);
			return { ...base, sizes: { ...base.sizes, [action.id]: size } };
		}
		case "reorder":
		case "movePage": {
			// Dropping onto itself must not shift it to the end of the page.
			if (action.before === action.id) return base;
			return placeWidget(base, action.id, action.page, action.before ?? null);
		}
		default:
			return base;
	}
}

/**
 * First-fit dense 2-column packing: row-major scan, first free rectangle.
 * Later 1x1 tiles can backfill holes left by earlier wide/big tiles.
 */
export function packWidgetLayout(
	ids: readonly WidgetId[],
	sizes: WidgetLayoutState["sizes"],
): { id: WidgetId; size: WidgetSize; row: number; col: number }[] {
	const occupied = new Set<string>();
	const placed: { id: WidgetId; size: WidgetSize; row: number; col: number }[] = [];
	for (const id of ids) {
		const size = widgetSize(id, sizes);
		const width = size === "sq" ? 1 : 2;
		const height = size === "big" ? 2 : 1;
		for (let row = 0; ; row += 1) {
			let found = false;
			for (let col = 0; col <= 2 - width; col += 1) {
				let free = true;
				for (let r = row; r < row + height && free; r += 1) {
					for (let c = col; c < col + width; c += 1) {
						if (occupied.has(`${r}:${c}`)) { free = false; break; }
					}
				}
				if (!free) continue;
				for (let r = row; r < row + height; r += 1) {
					for (let c = col; c < col + width; c += 1) occupied.add(`${r}:${c}`);
				}
				placed.push({ id, size, row, col });
				found = true;
				break;
			}
			if (found) break;
		}
	}
	return placed;
}

/** Editing shows both pages as drop targets; otherwise empty pages are gone. */
export function activeWidgetPages(state: WidgetLayoutState, editing: boolean): PageId[] {
	if (editing) return ["study", "more"];
	const active: PageId[] = [];
	if (state.pages.study.length > 0) active.push("study");
	if (state.pages.more.length > 0) active.push("more");
	return active;
}
