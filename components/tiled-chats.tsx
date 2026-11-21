"use client";

/**
 * TILED CHATS (T17): up to three full chats side by side with one side panel,
 * bound to the focused tile. This component owns the tile ids, focus/LRU,
 * divider widths, the narrow tab strip, URL sync and the add/focus event seams;
 * each tile is an ordinary <Chat /> with its own DOM id namespace.
 */

import {
	Fragment,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type PointerEvent as ReactPointerEvent,
	type WheelEvent as ReactWheelEvent,
} from "react";
import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { Chat } from "@/components/chat";
import { SidePanel, SidePanelProvider } from "@/components/panel/side-panel";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	addTileId,
	clampTileFractions,
	moveTileFocus,
	swipeStep,
	tilesNeedTabs,
	type ChatPlacement,
	type LhMessage,
} from "@/src/core";

/** Everything a tile needs to render its Chat, supplied by the server route. */
export interface TiledChatPayload {
	id: string;
	title: string;
	kind?: "teach" | "practice";
	startMode?: "scratch" | "check";
	notesHref?: string;
	placement?: ChatPlacement;
	initialMessages: LhMessage[];
	initialError?: string;
	initiallyInFlight?: boolean;
	initiallyCompacting?: boolean;
	initialConfigured?: boolean;
}

const MIN_TILE = 360;
const SWIPE_THRESHOLD = 60;
const SWIPE_COOLDOWN_MS = 250;

function equalFractions(n: number): number[] {
	return n > 0 ? Array.from({ length: n }, () => 1 / n) : [];
}

export function TiledChats({ initialIds, chats }: {
	initialIds: string[];
	chats: Record<string, TiledChatPayload>;
}) {
	const router = useRouter();
	// Hand-typed or stale URLs can carry ids with no record: drop them before
	// any render (no error card) and repair the address bar.
	const valid = useMemo(() => initialIds.filter(id => !!chats[id]), [initialIds, chats]);
	const [ids, setIds] = useState<string[]>(valid);
	const [recent, setRecent] = useState<string[]>(valid);
	const [focusedIndex, setFocusedIndex] = useState(0);
	const [fractions, setFractions] = useState<number[]>(() => equalFractions(valid.length));
	const [needTabs, setNeedTabs] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const rowRef = useRef<HTMLDivElement>(null);

	// Refs keep the window/DOM listeners and drag handlers on stable identities
	// while always reading the latest state (same pattern as Chat's seams).
	const idsRef = useRef(ids); idsRef.current = ids;
	const recentRef = useRef(recent); recentRef.current = recent;
	const focusedIndexRef = useRef(focusedIndex); focusedIndexRef.current = focusedIndex;
	const fractionsRef = useRef(fractions); fractionsRef.current = fractions;
	const needTabsRef = useRef(needTabs); needTabsRef.current = needTabs;

	const syncUrl = useCallback((next: string[]) => {
		router.replace(`/tiles?ids=${next.join(",")}`);
	}, [router]);

	useEffect(() => {
		if (valid.join(",") !== initialIds.join(",")) syncUrl(valid);
	}, [initialIds, valid, syncUrl]);

	// Browser back/forward — and the force-dynamic payload that follows an
	// add/close — arrive as new server props. Adopt the new id set while keeping
	// the locally focused chat focused when it survives in that set. A same-id
	// payload refresh (a turn advanced) is a no-op, so drafts/focus never reset.
	useEffect(() => {
		if (valid.join(",") === idsRef.current.join(",")) return;
		const focusedId = idsRef.current[focusedIndexRef.current];
		const kept = valid.filter(id => recentRef.current.includes(id));
		const ordered = focusedId && valid.includes(focusedId)
			? [focusedId, ...kept.filter(candidate => candidate !== focusedId)]
			: kept;
		setIds(valid);
		setRecent(ordered);
		setFocusedIndex(focusedId ? Math.max(0, valid.indexOf(focusedId)) : 0);
		setFractions(equalFractions(valid.length));
	}, [valid]);

	// The single focus seam: every entry point (pointer, tab, keyboard, swipe)
	// moves its id to the front of the LRU and clamps the index. A plain refocus
	// never touches the URL — only add/close/filter changes the tile order.
	const focusTile = useCallback((index: number) => {
		const current = idsRef.current;
		if (current.length === 0) return;
		const clamped = Math.max(0, Math.min(current.length - 1, index));
		const id = current[clamped];
		if (!id) return;
		if (focusedIndexRef.current === clamped && recentRef.current[0] === id) return;
		setRecent([id, ...recentRef.current.filter(candidate => candidate !== id && current.includes(candidate))]);
		setFocusedIndex(clamped);
	}, []);

	// Close: one tile left returns to the plain chat route; otherwise remove it,
	// focus its left neighbour (clamped) and sync the URL with the new order.
	const closeTile = useCallback((index: number) => {
		const current = idsRef.current;
		const id = current[index];
		if (!id) return;
		if (current.length === 1) {
			router.push(`/chat/${encodeURIComponent(id)}`);
			return;
		}
		const next = current.filter((_, i) => i !== index);
		const nextFocus = moveTileFocus(index, current.length - 1, -1);
		const focused = next[Math.min(nextFocus, next.length - 1)] ?? next[0]!;
		setIds(next);
		setRecent([focused, ...recentRef.current.filter(candidate => candidate !== id && candidate !== focused)]);
		setFocusedIndex(next.indexOf(focused));
		setFractions(equalFractions(next.length));
		syncUrl(next);
	}, [router, syncUrl]);

	// Sidebar "Open in tile" on this route adds into the live board; elsewhere
	// the sidebar navigates to a fresh one-tile board itself.
	useEffect(() => {
		const onAdd = (event: Event) => {
			const { id } = (event as CustomEvent<{ id: string }>).detail;
			// The id need not be in the current server payload: the replace below
			// makes the force-dynamic route fetch and supply that chat. A known id
			// simply gets focused (addTileId dedupes) without moving the board.
			if (!id) return;
			const result = addTileId(idsRef.current, recentRef.current, id);
			setIds(result.ids);
			setRecent(result.recent);
			setFocusedIndex(result.ids.indexOf(result.focusedId));
			setFractions(equalFractions(result.ids.length));
			syncUrl(result.ids);
		};
		window.addEventListener("lh:tiles-add", onAdd);
		return () => window.removeEventListener("lh:tiles-add", onAdd);
	}, [syncUrl]);

	// Ctrl+Alt+←/→ steps focus, even from the composer. No registry entry: this
	// is owned by the board, and mod+alt+arrow types nothing into a text field.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.repeat || !event.ctrlKey || !event.altKey) return;
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			const dir = event.key === "ArrowLeft" ? -1 : 1;
			focusTile(moveTileFocus(focusedIndexRef.current, idsRef.current.length, dir));
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [focusTile]);

	// Narrow containers switch to one tile + tabs. Widening restores the stored
	// fractions (we never overwrite them in tab mode).
	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const measure = () => setNeedTabs(tilesNeedTabs(container.clientWidth, MIN_TILE));
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(container);
		return () => observer?.disconnect();
	}, []);

	// Trackpad horizontal swipe: accumulate, then one clamp-free focus step per
	// gesture. Never preventDefault — the row does not scroll.
	const swipeRef = useRef({ acc: 0, last: 0 });
	const onWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
		const step = swipeStep(event.deltaX, event.deltaY, swipeRef.current.acc, SWIPE_THRESHOLD);
		swipeRef.current.acc = step.acc;
		if (!step.fired) return;
		const now = Date.now();
		if (now - swipeRef.current.last < SWIPE_COOLDOWN_MS) return;
		swipeRef.current.last = now;
		const dir: -1 | 1 = step.dir === 1 ? 1 : -1; // fired ⇒ non-zero
		focusTile(moveTileFocus(focusedIndexRef.current, idsRef.current.length, dir));
	}, [focusTile]);

	// Divider drag steals width from the adjacent tile only, clamped to MIN_TILE.
	const startDrag = useCallback((index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
		event.preventDefault();
		const row = rowRef.current;
		if (!row || needTabsRef.current) return;
		const width = row.clientWidth;
		const left = fractionsRef.current[index] ?? 0;
		const right = fractionsRef.current[index + 1] ?? 0;
		const pairSum = left + right;
		if (pairSum <= 0) return;
		const startX = event.clientX;
		const move = (e: PointerEvent) => {
			const wanted = left + (e.clientX - startX) / width;
			// Normalize the pair to sum 1 for the shared clamp, then scale back
			// to whole-row fractions. The neighbour keeps the pair's total.
			const clamped = clampTileFractions([wanted / pairSum, 1 - wanted / pairSum], width * pairSum, MIN_TILE);
			const nextLeft = (clamped[0] ?? left / pairSum) * pairSum;
			setFractions(previous => {
				const next = [...previous];
				next[index] = nextLeft;
				next[index + 1] = pairSum - nextLeft;
				return next;
			});
		};
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	}, []);

	const activeId = ids[Math.min(focusedIndex, ids.length - 1)] ?? ids[0] ?? "";
	const activeChat = activeId ? chats[activeId] : undefined;

	return (
		<SidePanelProvider chatId={activeId} subjectId={activeChat?.placement?.subjectId}>
		<div ref={containerRef} data-testid="tiled-chats" className="flex h-full min-w-0 overflow-hidden">
			<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
				{needTabs && (
					<div className="flex h-9 shrink-0 items-end gap-1 border-b border-border bg-background px-2">
						{ids.map((id, i) => (
							<button
								key={id}
								type="button"
								data-testid={`tile-tab-${i}`}
								aria-current={i === focusedIndex ? "true" : undefined}
								onClick={() => focusTile(i)}
								className={cn(
									"h-8 px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
									i === focusedIndex && "border-b-2 border-[var(--lh-accent)] text-foreground"
								)}
							>
								{chats[id]?.title ?? id}
							</button>
						))}
					</div>
				)}
				<div ref={rowRef} className="flex min-w-0 flex-1 overflow-hidden" onWheel={onWheel}>
					{ids.map((id, i) => {
						const chat = chats[id];
						if (!chat) return null;
						const focused = i === focusedIndex;
						return (
							<Fragment key={id}>
								<div
									onPointerDown={() => focusTile(i)}
									onFocus={() => focusTile(i)}
									className={cn(
										"relative min-w-0 shrink-0",
										// Keep every tile mounted in tab mode: hiding (not
										// unmounting) preserves drafts, scroll and live turns.
										needTabs && !focused && "hidden",
										focused
											? "z-10 outline outline-1 -outline-offset-1 outline-[var(--lh-accent)]"
											: "hover:outline hover:outline-1 hover:outline-[var(--lh-border-strong)]"
									)}
									// Tab mode shows one full-width tile; stored fractions
									// stay untouched so widening restores the manual drag.
									style={{ width: needTabs ? "100%" : `${(fractions[i] ?? 1 / ids.length) * 100}%` }}
								>
									<Chat
										key={id}
										chatId={chat.id}
										title={chat.title}
										kind={chat.kind ?? "teach"}
										startMode={chat.startMode}
										notesHref={chat.notesHref}
										placement={chat.placement}
										initialMessages={chat.initialMessages}
										initialError={chat.initialError}
										initiallyInFlight={chat.initiallyInFlight}
										initiallyCompacting={chat.initiallyCompacting}
										initialConfigured={chat.initialConfigured}
										tiled={{ index: i, focused }}
										idPrefix={`tile-${i}-`}
										topBarExtra={
											<Button
												type="button"
												variant="ghost"
												size="icon"
												data-testid={`tile-close-${i}`}
												aria-label="Close tile"
												className="z-10 size-7 hover:bg-accent"
												onClick={() => closeTile(i)}
											>
												<XIcon className="size-4" aria-hidden />
											</Button>
										}
									/>
								</div>
								{!needTabs && i < ids.length - 1 && (
									<div
										role="separator"
										aria-orientation="vertical"
										data-testid={`tile-divider-${i}`}
										onPointerDown={startDrag(i)}
										className="w-1.5 shrink-0 cursor-col-resize bg-border hover:bg-[var(--lh-border-strong)]"
									/>
								)}
							</Fragment>
						);
					})}
				</div>
			</div>
			<SidePanel />
		</div>
		</SidePanelProvider>
	);
}
