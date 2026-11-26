/**
 * T74 — pure geometry and persisted state for the Today widget rail. No DOM,
 * no React: the scroller derives its page from a scroll offset and restores it
 * from localStorage, while T75 can grow the same state into an editor.
 */

export type PageId = "study" | "more";
export type WidgetSize = "sq" | "wide" | "big";
export type WidgetId =
	| "readiness"
	| "flashcards"
	| "nextExam"
	| "map"
	| "continue"
	| "leastRead"
	| "date"
	| "focus";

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
	hidden: [],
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

function readIds(value: unknown): WidgetId[] {
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is WidgetId => typeof entry === "string" && KNOWN_IDS.has(entry));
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
		for (const meta of WIDGET_REGISTRY) {
			if (seen.has(meta.id)) continue;
			hidden.push(meta.id);
			seen.add(meta.id);
		}

		const sizes: Partial<Record<WidgetId, WidgetSize>> = {};
		const rawSizes = source.sizes;
		if (rawSizes && typeof rawSizes === "object" && !Array.isArray(rawSizes)) {
			for (const [key, value] of Object.entries(rawSizes)) {
				if (!KNOWN_IDS.has(key)) continue;
				const id = key as WidgetId;
				const meta = META_BY_ID.get(id)!;
				sizes[id] = meta.allowedSizes.includes(value as WidgetSize) ? value as WidgetSize : meta.defaultSize;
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
