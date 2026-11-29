"use client";

/**
 * 03-T142 — one tile window: Chrome-like tab strip (28px, shown only when a
 * group holds more than one tab), focus ring, the registered renderer body,
 * the four-item overflow menu and the pointer-drag handle on its title bar.
 * All layout decisions stay in the parent strip; this component only reports
 * pointer events and asks for the reducer actions it needs.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
	FileTextIcon,
	GripVerticalIcon,
	LayersIcon,
	MessageSquareIcon,
	PanelLeftIcon,
	PresentationIcon,
	XIcon,
} from "lucide-react";
import type { Library, OpenTileOptions, ShortcutId, Subject, TileComponentProps, TileKind, TileRef } from "@/src/core";
import { tileComponent } from "./tile-registry.tsx";
import styles from "./study-space.module.css";

/** The icon for a tile kind — same visual vocabulary as the Files panel. */
export function kindIcon(kind: TileKind) {
	if (kind === "slides") return PresentationIcon;
	if (kind === "generated") return LayersIcon;
	if (kind === "chat") return MessageSquareIcon;
	return FileTextIcon;
}

export interface TileWindowProps {
	tile: TileRef;
	focused: boolean;
	subject?: Subject;
	/** The full study library, used by renderers that resolve cross-material links. */
	library?: Library;
	/** All tabs in this group, in order. */
	tabs?: TileRef[];
	/** Which tab is currently rendered inside this window. */
	activeTabId?: string;
	/** Id of the group this window belongs to (used by the strip's drag hit-test). */
	groupId?: string;
	onSetActiveTab?: (tabId: string) => void;
	onCloseTab?: (tabId: string) => void;
	onReorderTab?: (tabId: string, toIndex: number) => void;
	/** T153 — the one pointer drag system. Docked windows forward their tab
	 *  and title-bar/grip pointerdowns to `useWorkspaceDrag`; the optional
	 *  HTML5 drag path remains for standalone embedders only. */
	onWorkspaceTabDown?: (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => void;
	onWorkspaceWindowDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** False for docked windows: no HTML5 drag-and-drop in the new system. */
	nativeDrag?: boolean;
	/** Drop a tab from another group onto this tab bar. */
	onTabDockOn?: (tabId: string, ontoId: string) => void;
	onFocus: () => void;
	onClose: () => void;
	onCycleWidth: () => void;
	onMoveNewColumn: () => void;
	onStackPrevious: () => void;
	/** T158 — every tiling shortcut also has a ⋯ menu item. */
	onRunShortcut?: (id: ShortcutId) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onTitlePointerDown?: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
	onTitlePointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onTitlePointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** True when this window is a float: tiling actions are guarded to no-op,
	 *  so the ⋯ menu shows only Close. Floats are no longer created by the
	 *  study-space shell; embedders may still pass this to dim the menu. */
	floating?: boolean;
}

type TileMenuItem =
	| { label: string; action: "new" | "stack" | "width" | "close" }
	| { label: string; action: "shortcut"; id: ShortcutId };

/** Older window controls stay at the top level (they are not all aliases of
 *  the new chords — "Stack below previous window" targets a different column). */
const WINDOW_MENU_ITEMS: readonly TileMenuItem[] = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack below previous window", action: "stack" },
	{ label: "Cycle width", action: "width" },
];

/** Review 8 — the tiling shortcuts live in their own submenu instead of
 *  crowding the ⋯ list. Same ids as the gallery, one resolution path. */
const TILING_MENU_ITEMS: readonly TileMenuItem[] = [
	{ label: "Join tab left", action: "shortcut", id: "ws-join-left" },
	{ label: "Join tab right", action: "shortcut", id: "ws-join-right" },
	{ label: "Split tab out", action: "shortcut", id: "ws-split-out" },
	{ label: "Stack above", action: "shortcut", id: "ws-stack-above" },
	{ label: "Stack below", action: "shortcut", id: "ws-stack-below" },
	{ label: "Gather all tabs", action: "shortcut", id: "ws-gather" },
	{ label: "Spread tabs out", action: "shortcut", id: "ws-spread" },
	{ label: "Top-left quarter", action: "shortcut", id: "ws-quarter-1" },
	{ label: "Top-right quarter", action: "shortcut", id: "ws-quarter-2" },
	{ label: "Bottom-left quarter", action: "shortcut", id: "ws-quarter-3" },
	{ label: "Bottom-right quarter", action: "shortcut", id: "ws-quarter-4" },
	{ label: "Quarter left", action: "shortcut", id: "ws-quarter-left" },
	{ label: "Quarter right", action: "shortcut", id: "ws-quarter-right" },
	{ label: "Quarter up", action: "shortcut", id: "ws-quarter-up" },
	{ label: "Quarter down", action: "shortcut", id: "ws-quarter-down" },
	{ label: "Narrower column", action: "shortcut", id: "ws-width-prev" },
	{ label: "Wider column", action: "shortcut", id: "ws-width-next" },
	{ label: "Fullscreen window", action: "shortcut", id: "ws-fullscreen" },
];

/** One Chrome-style tab: icon + truncated title + close ×, with middle-click
 *  close. Docked tabs hand their pointerdown to the one pointer drag system
 *  (T153); the native dragstart/drop path remains for standalone embedders. */
function TabButton({
	info, active, index, onSelect, onClose,
	nativeDrag, onWorkspaceDown,
}: {
	info: TileRef;
	active: boolean;
	index: number;
	onSelect: (id: string) => void;
	onClose: (id: string) => void;
	/** T153 — the new pointer-only drag session owns the whole gesture. */
	onWorkspaceDown?: (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => void;
	/** False for docked windows: no HTML5 drag-and-drop in the new system. */
	nativeDrag?: boolean;
}) {
	const Icon = kindIcon(info.kind);
	const id = info.id;
	const gesture = useRef<{ pointerId: number; startX: number; startY: number; started: boolean } | null>(null);
	const suppressClick = useRef(false);
	const release = (event: ReactPointerEvent<HTMLDivElement>) => {
		const target = event.currentTarget;
		if (typeof target.hasPointerCapture === "function" && target.hasPointerCapture(event.pointerId)) {
			target.releasePointerCapture(event.pointerId);
		}
	};
	return (
		<div
			className={`${styles.tab} ${active ? styles.tabActive : ""}`}
			data-testid={`tab-${id}`}
			data-tab-id={id}
			data-dnd-tab
			data-tab-index={index}
			id={`tab-${id}`}
			role="tab"
			aria-selected={active}
			/* Roving tabindex: only the active tab is in the tab order; the
			 * arrow keys below move between them (WAI-ARIA tablist pattern). */
			tabIndex={active ? 0 : -1}
			aria-controls={active ? `tabpanel-${info.id}` : undefined}
			title={info.title}
			draggable={nativeDrag !== false}
			onDragStart={(event) => {
				// Native drag owns the gesture: stand down the pointer reorder
				// so one drag has one outcome.
				gesture.current = null;
				event.dataTransfer?.setData("text/tab-id", id);
				event.dataTransfer?.setData("text/plain", id);
			}}
			onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
				if (onWorkspaceDown) { onWorkspaceDown(event, id); return; }
				if (event.button !== 0) return;
				gesture.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
				suppressClick.current = false;
				if (typeof event.currentTarget.setPointerCapture === "function") {
					event.currentTarget.setPointerCapture(event.pointerId);
				}
			}}
			onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
				if (onWorkspaceDown) return;
				const activeGesture = gesture.current;
				if (!activeGesture || activeGesture.pointerId !== event.pointerId) return;
				if (!activeGesture.started) {
					const distance = Math.hypot(event.clientX - activeGesture.startX, event.clientY - activeGesture.startY);
					if (distance <= 5) return;
					activeGesture.started = true;
				}
			}}
			onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
				if (onWorkspaceDown) return;
				const activeGesture = gesture.current;
				gesture.current = null;
				release(event);
				if (activeGesture?.started) suppressClick.current = true;
			}}
			onPointerCancel={(event: ReactPointerEvent<HTMLDivElement>) => {
				if (onWorkspaceDown) return;
				const activeGesture = gesture.current;
				gesture.current = null;
				release(event);
				if (activeGesture?.started) suppressClick.current = true;
			}}
			onClick={(event: ReactMouseEvent<HTMLDivElement>) => {
				if (event.button !== 0) return;
				if (suppressClick.current) { suppressClick.current = false; return; }
				onSelect(id);
			}}
			onAuxClick={(event: ReactMouseEvent<HTMLDivElement>) => {
				if (event.button === 1) { event.preventDefault(); onClose(id); }
			}}
		>
			<Icon size={12} className={styles.tabIcon} aria-hidden="true" />
			<span className={styles.tabTitle}>{info.title}</span>
			<button
				type="button"
				className={styles.tabClose}
				aria-label={`Close ${info.title}`}
				onPointerDown={(event) => event.stopPropagation()}
				onClick={(event) => { event.stopPropagation(); onClose(id); }}
			>
				<XIcon size={10} aria-hidden="true" />
			</button>
		</div>
	);
}

function TileWindowImpl({
	tile, focused, floating, subject, library, tabs, activeTabId, groupId,
	onSetActiveTab, onCloseTab, onTabDockOn,
	onWorkspaceTabDown, onWorkspaceWindowDown, nativeDrag,
	onFocus, onClose, onCycleWidth, onMoveNewColumn, onStackPrevious, onRunShortcut,
	onSetState, onOpenTile,
	onTitlePointerDown, onTitlePointerMove, onTitlePointerUp,
}: TileWindowProps) {
	const [menuOpen, setMenuOpen] = useState(false);
	const [tilingOpen, setTilingOpen] = useState(false);
	const menuRoot = useRef<HTMLDivElement | null>(null);
	const tabStripRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!menuOpen) return;
		const dismissOutside = (event: PointerEvent) => {
			if (!menuRoot.current?.contains(event.target as Node)) {
				setMenuOpen(false);
				setTilingOpen(false);
			}
		};
		const dismissEsc = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setMenuOpen(false);
				setTilingOpen(false);
			}
		};
		document.addEventListener("pointerdown", dismissOutside);
		document.addEventListener("keydown", dismissEsc, true);
		return () => {
			document.removeEventListener("pointerdown", dismissOutside);
			document.removeEventListener("keydown", dismissEsc, true);
		};
	}, [menuOpen]);

	const Icon = kindIcon(tile.kind);
	const Body = tileComponent(tile.kind);
	// PERF — stable props for the renderer: a shell re-render (focus, resize,
	// files query) no longer forces every tile body to rebuild its closures.
	const setStateForTile = useCallback(
		(partial: Record<string, unknown>) => onSetState(tile.id, partial),
		[onSetState, tile.id],
	);
	const bodyProps = useMemo<TileComponentProps>(() => ({
		tile,
		focused,
		setState: setStateForTile,
		openTile: onOpenTile,
		...(subject ? { subject } : {}),
	}), [tile, focused, setStateForTile, onOpenTile, subject]);

	const runMenu = (item: TileMenuItem) => {
		setMenuOpen(false);
		setTilingOpen(false);
		if (item.action === "shortcut") onRunShortcut?.(item.id);
		else if (item.action === "new") onMoveNewColumn();
		else if (item.action === "stack") onStackPrevious();
		else if (item.action === "width") onCycleWidth();
		else onClose();
	};

	const renderItem = (item: TileMenuItem) => (
		<button
			key={"id" in item ? item.id : item.label}
			type="button"
			role="menuitem"
			className={styles.menuItem}
			data-testid={`tile-menu-${"id" in item ? item.id : item.action}-${tile.id}`}
			onClick={() => runMenu(item)}
		>
			{item.label}
		</button>
	);

	/** Arrow/Home/End walk the tab strip and move DOM focus with the active tab.
	 *  This is the keyboard half of the roving tabindex set on each TabButton. */
	const onTabStripKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (!tabs || tabs.length < 2) return;
		const key = event.key;
		if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
		const fromTab = (event.target as Element | null)?.getAttribute?.("data-tab-id") ?? activeTabId;
		const from = tabs.findIndex((tab) => tab.id === fromTab);
		if (from < 0) return;
		event.preventDefault();
		event.stopPropagation();
		const next = key === "Home" ? 0
			: key === "End" ? tabs.length - 1
			: key === "ArrowLeft" ? (from - 1 + tabs.length) % tabs.length
			: (from + 1) % tabs.length;
		const id = tabs[next]!.id;
		onSetActiveTab?.(id);
		const focusTab = () => tabStripRef.current?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus?.();
		// DOM shims used by the UI tests have no rAF; focus synchronously there.
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(focusTab);
		else focusTab();
	};

	const showTabs = Boolean(tabs && tabs.length > 1);
	return (
		<article
			data-testid={`tile-${tile.id}`}
			data-tile-id={tile.id}
			data-group-tab={activeTabId ?? tile.id}
			data-group-id={groupId}
			data-dnd-window
			className={`${styles.tile} ${focused ? styles.focused : ""}`}
			onPointerDown={onFocus}
		>
			{showTabs && (
				<div
					ref={tabStripRef}
					className={styles.tabStrip}
					role="tablist"
					aria-label="Open tabs"
					data-tab-bar-id={groupId ?? tile.id}
					data-dnd-tabbar
					data-group-id={groupId ?? tile.id}
					onKeyDown={onTabStripKeyDown}
					onDragOver={(event) => { if (nativeDrag !== false && onTabDockOn) event.preventDefault(); }}
					onDrop={(event) => {
						if (nativeDrag === false || !onTabDockOn) return;
						event.preventDefault();
						const dragged = event.dataTransfer?.getData("text/tab-id")
							|| event.dataTransfer?.getData("text/plain");
						if (dragged && dragged !== activeTabId) onTabDockOn(dragged, activeTabId ?? tile.id);
					}}
				>
					{tabs!.map((info, index) => (
						<TabButton
							key={info.id}
							info={info}
							index={index}
							active={activeTabId === info.id}
							onSelect={(id) => onSetActiveTab?.(id)}
							onClose={(id) => onCloseTab?.(id)}
							/* T153: docked tabs use the one pointer drag system. */
							onWorkspaceDown={onWorkspaceTabDown}
							nativeDrag={nativeDrag}
						/>
					))}
				</div>
			)}
			<div
				className={`${styles.titleBar} lh-no-drag`}
				data-dnd-titlebar
				onPointerDown={(event) => {
					event.preventDefault();
					if (onWorkspaceWindowDown) {
						onWorkspaceWindowDown(event);
						return;
					}
					onFocus();
					event.currentTarget.setPointerCapture(event.pointerId);
					onTitlePointerDown?.(event, tile.id);
				}}
				onPointerMove={onTitlePointerMove}
				onPointerUp={onTitlePointerUp}
				onPointerCancel={onTitlePointerUp}
			>
				<span className={styles.tileGrip} data-dnd-grip aria-hidden="true">
					<GripVerticalIcon size={10} />
				</span>
				<Icon size={14} className={styles.titleIcon} aria-hidden="true" />
				<span className={styles.title} title={tile.title}>{tile.title}</span>
				<span className={styles.titleSpacer} />
				<button
					type="button"
					className={styles.titleButton}
					aria-label="Cycle column width"
					title="Cycle column width"
					onPointerDown={(event) => event.stopPropagation()}
					onClick={onCycleWidth}
				>
					<PanelLeftIcon size={14} aria-hidden="true" />
				</button>
				<div className={styles.menuRoot} ref={menuRoot}>
					<button
						type="button"
						className={styles.titleButton}
						aria-label="Tile options"
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={() => setMenuOpen((open) => !open)}
					>
						...
					</button>
					{menuOpen && (
						<div className={styles.menu} role="menu" aria-label="Tile options">
							{/* Review 8 — floats only get Close: every tiling action
							    is guarded to docked windows and would be inert. */}
							{!floating && WINDOW_MENU_ITEMS.map(renderItem)}
							{!floating && (
								<div className={styles.menuSubmenu}>
									<button
										type="button"
										role="menuitem"
										aria-haspopup="menu"
										aria-expanded={tilingOpen}
										className={styles.menuItem}
										data-testid={`tiling-menu-${tile.id}`}
										onClick={() => setTilingOpen((open) => !open)}
									>
										Tiling ▸
									</button>
									{tilingOpen && (
										<div className={styles.menuSubmenuItems} role="menu" aria-label="Tiling shortcuts">
											{TILING_MENU_ITEMS.map(renderItem)}
										</div>
									)}
								</div>
							)}
							{renderItem({ label: "Close", action: "close" })}
						</div>
					)}
				</div>
				<button
					type="button"
					className={`${styles.titleButton} ${styles.closeButton}`}
					aria-label={`Close ${tile.title}`}
					title="Close"
					onPointerDown={(event) => event.stopPropagation()}
					onClick={onClose}
				>
					<XIcon size={14} aria-hidden="true" />
				</button>
			</div>
			<div
				className={styles.tileBody}
				data-dnd-tile-body
				data-tile-scroll
				role="tabpanel"
				id={`tabpanel-${activeTabId ?? tile.id}`}
				aria-labelledby={showTabs ? `tab-${activeTabId ?? tile.id}` : undefined}
			>
				{Body ? <Body {...bodyProps} /> : null}
			</div>
		</article>
	);
}

export const TileWindow = memo(TileWindowImpl);
