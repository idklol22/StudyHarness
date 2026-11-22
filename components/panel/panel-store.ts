/** The chat side panel's open items: a pure reducer plus sessionStorage (de)serialisation. */
export type PanelKind = "pdf" | "note" | "figure" | "files";
export interface PanelItem {
	kind: PanelKind;
	/** materialId for pdf/note, snapshotId for figure, "files" for the picker. */
	id: string;
	title: string;
	subjectId?: string;
	page?: number;
	/** Bumped on every open so a re-open at a new page scrolls an already-open reader. */
	nonce?: number;
	/** Distinguishes repeated citation opens of the same file into separate tabs. */
	instance?: number;
	caption?: string;
	/** Figures: the lecture file the crop came from (for "Open page"). */
	materialId?: string;
}
export interface PanelState { items: PanelItem[]; activeKey: string | null }
export type PanelAction =
	| { type: "open"; item: PanelItem; newTab?: true }
	| { type: "close"; key: string }
	| { type: "focus"; key: string }
	| { type: "clear" };

export const emptyPanel: PanelState = { items: [], activeKey: null };
export const itemKey = (item: Pick<PanelItem, "kind" | "id" | "instance">) => `${item.kind}:${item.id}${item.instance != null ? "#" + item.instance : ""}`;

/** T47: the sessionStorage marker that makes the files strip's auto-open a
 *  one-time event per chat. It is view state, not part of the panel record. */
export const panelInitializedKey = (chatId: string) => `lh.panel.initialized.${chatId}`;

/**
 * T47 — pure seam for the panel's initial items. An existing saved record (or
 * a chat whose files item was already auto-opened once) is returned verbatim;
 * otherwise a fresh chat WITH a subject opens the shared files picker exactly
 * once, and a chat with no subject opens nothing. Never mutates `saved`.
 */
export function initialPanelItems(
	saved: PanelState | null | undefined,
	initialized: boolean,
	subjectId?: string,
): PanelItem[] {
	if (saved && (initialized || saved.items.length > 0)) return saved.items;
	return subjectId ? [{ kind: "files", id: "files", title: "Files", subjectId }] : [];
}

export function panelReducer(state: PanelState, action: PanelAction): PanelState {
	switch (action.type) {
		case "open": {
			if (action.newTab) {
				const base = `${action.item.kind}:${action.item.id}`;
				const instance = 1 + state.items.reduce((max, i) => `${i.kind}:${i.id}` === base ? Math.max(max, i.instance ?? 0) : max, 0);
				const item: PanelItem = { ...action.item, instance, nonce: 1 };
				return { items: [...state.items, item], activeKey: itemKey(item) };
			}
			const key = itemKey(action.item);
			const existing = state.items.find((i) => itemKey(i) === key);
			if (!existing) return { items: [...state.items, { ...action.item, nonce: 1 }], activeKey: key };
			const merged = { ...existing, ...action.item, page: action.item.page ?? existing.page, nonce: (existing.nonce ?? 0) + 1 };
			return { items: state.items.map((i) => itemKey(i) === key ? merged : i), activeKey: key };
		}
		case "close": {
			const index = state.items.findIndex((i) => itemKey(i) === action.key);
			if (index < 0) return state;
			const items = state.items.filter((_, n) => n !== index);
			if (state.activeKey !== action.key) return { items, activeKey: state.activeKey };
			const next = items[Math.min(index, items.length - 1)];
			return { items, activeKey: next ? itemKey(next) : null };
		}
		case "focus":
			return state.items.some((i) => itemKey(i) === action.key) && state.activeKey !== action.key ? { ...state, activeKey: action.key } : state;
		case "clear":
			return emptyPanel;
	}
}

const storageKey = (chatId: string) => `lh.panel.items.${chatId}`;
export const serializePanel = (state: PanelState): string => JSON.stringify(state);
export function parsePanel(raw: string | null | undefined): PanelState {
	try {
		const v = JSON.parse(raw ?? "") as Partial<PanelState>;
		const items = (Array.isArray(v.items) ? v.items : []).filter((i): i is PanelItem =>
			!!i && ["pdf", "note", "figure", "files"].includes(i.kind) && typeof i.id === "string" && typeof i.title === "string");
		const last = items[items.length - 1];
		const activeKey = typeof v.activeKey === "string" && items.some((i) => itemKey(i) === v.activeKey) ? v.activeKey : last ? itemKey(last) : null;
		return { items, activeKey };
	} catch { return emptyPanel; }
}
export function loadPanel(chatId: string): PanelState {
	try { return parsePanel(window.sessionStorage.getItem(storageKey(chatId))); } catch { return emptyPanel; }
}
export function savePanel(chatId: string, state: PanelState): void {
	try {
		if (state.items.length) window.sessionStorage.setItem(storageKey(chatId), serializePanel(state));
		else window.sessionStorage.removeItem(storageKey(chatId));
	} catch { /* best effort */ }
}

export const PANEL_WIDTH_KEY = "lh.panel.width";
/** The panel's share of the chat surface, kept so chat stays >= minChat px and the panel >= minPanel px. */
export function clampPanelFraction(f: number, total: number, minChat = 420, minPanel = 320): number {
	if (!Number.isFinite(f)) return 0.5;
	const t = Math.max(total, 1);
	const lo = Math.min(0.8, minPanel / t);
	const hi = Math.max(lo, 1 - minChat / t);
	return Math.min(hi, Math.max(lo, f));
}

/**
 * T59 — nudge the chat↔workspace split by a pixel delta. `dx > 0` grows the
 * right-hand workspace side (and shrinks the chat column), matching the host
 * splitter's `resizeMainColumn` sign and the `ws-grow-width` chord. With an
 * empty right side there is no layout column to resize, so this is the whole
 * resize; clamping keeps both sides usable and never sticks at a dead edge.
 */
export function resizePanelByPixels(fraction: number, dx: number, total: number, minChat = 420, minPanel = 320): number {
	if (!Number.isFinite(dx)) return clampPanelFraction(fraction, total, minChat, minPanel);
	return clampPanelFraction(fraction + dx / Math.max(total, 1), total, minChat, minPanel);
}
