"use client";

/**
 * 03-T142 — one tile window: Chrome-like tab strip (28px, shown only when a
 * group holds more than one tab), focus ring, the registered renderer body,
 * the four-item overflow menu and the pointer-drag handle on its title bar.
 * All layout decisions stay in the parent strip; this component only reports
 * pointer events and asks for the reducer actions it needs.
 *
 * T140 — a floating tile exposes eight resize handles (4 edges + 4 corners)
 * inside the floating shell; each reports its direction to the shell.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import {
	FileTextIcon,
	LayersIcon,
	Maximize2Icon,
	MessageSquareIcon,
	Minimize2Icon,
	PanelLeftIcon,
	PresentationIcon,
	XIcon,
} from "lucide-react";
import type { FloatEdge, Library, OpenTileOptions, Subject, TileComponentProps, TileKind, TileRef } from "@/src/core";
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
	/** Pointer-drag reordering of a tab (5px threshold, owned by TabButton). */
	onTabDragStart?: (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => void;
	onTabDragMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onTabDragEnd?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** 04-T143 — pull a tab out of this group into its own floating window. */
	onTabFloat?: (tabId: string, point: { x: number; y: number }, start: { x: number; y: number }) => void;
	/** 04-T143 — drop a tab from another group/float onto this tab bar. */
	onTabDockOn?: (tabId: string, ontoId: string) => void;
	onFocus: () => void;
	onClose: () => void;
	onCycleWidth: () => void;
	onMoveNewColumn: () => void;
	onStackPrevious: () => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onTitlePointerDown: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
	onTitlePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onTitlePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** T139 — set on a floating tile: the shell owns drag, dock and resize. */
	floating?: boolean;
	/** The title-bar toggle: float a docked tile, dock a floating one. */
	onFloat?: () => void;
	onDock?: () => void;
	onRaise?: () => void;
	/** T140 — the handle's direction is passed to the shell's resize gesture. */
	onResizePointerDown?: (event: ReactPointerEvent<HTMLDivElement>, edge: FloatEdge) => void;
	onResizePointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onResizePointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** Grabbing a resize handle must still focus and raise a background tile;
	 *  the shell's own onPointerDown never sees the event (stopPropagation). */
	onResizeFocus?: () => void;
	onRaisePointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

/** Edges first, corners last: corners win where the two hit areas overlap. */
const EDGE_HANDLES: readonly { edge: FloatEdge; className: string }[] = [
	{ edge: "n", className: "floatResizeN" },
	{ edge: "e", className: "floatResizeE" },
	{ edge: "s", className: "floatResizeS" },
	{ edge: "w", className: "floatResizeW" },
];
const CORNER_HANDLES: readonly { edge: FloatEdge; className: string }[] = [
	{ edge: "ne", className: "floatResizeNE" },
	{ edge: "nw", className: "floatResizeNW" },
	{ edge: "se", className: "floatResizeSE" },
	{ edge: "sw", className: "floatResizeSW" },
];

export const floatResizeTestId = (edge: FloatEdge, tileId: string): string => `float-resize-${edge}-${tileId}`;

/** A tab-drag past this distance leaves the group as a float. */
const DRAG_THRESHOLD = 5;

const MENU_ITEMS = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack with previous", action: "stack" },
	{ label: "Cycle width", action: "width" },
	{ label: "Close", action: "close" },
] as const;

/** One Chrome-style tab: icon + truncated title + close ×, with middle-click
 *  close. Both drag paths are supported: a pointer drag past 5px either asks
 *  the strip to reorder it (HEAD) or pulls it into a float (BH), while the
 *  native dragstart/drop path docks it onto another group's tab bar (BH). */
function TabButton({
	info, active, onSelect, onClose,
	onDragStart, onDragMove, onDragEnd,
	onDragBegin, onTabPointerDown, onTabPointerMove, onTabPointerUp,
}: {
	info: TileRef;
	active: boolean;
	onSelect: (id: string) => void;
	onClose: (id: string) => void;
	/** Pointer-drag reordering of a tab (5px threshold, owned by the strip). */
	onDragStart?: (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => void;
	onDragMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onDragEnd?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	/** 04-T143 — native dragstart/drop docks this tab onto another tab bar. */
	onDragBegin?: () => void;
	/** 04-T143 — pointer-drag past the threshold pulls the tab into a float. */
	onTabPointerDown?: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
	onTabPointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onTabPointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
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
			role="tab"
			aria-selected={active}
			title={info.title}
			draggable
			onDragStart={(event) => {
				// Native drag owns the gesture: stand down both the pointer float
				// (BH) and the pointer reorder (HEAD) so one drag has one outcome.
				onDragBegin?.();
				gesture.current = null;
				event.dataTransfer?.setData("text/tab-id", id);
				event.dataTransfer?.setData("text/plain", id);
			}}
			onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
				onTabPointerDown?.(event, id);
				if (event.button !== 0) return;
				gesture.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
				suppressClick.current = false;
				if (typeof event.currentTarget.setPointerCapture === "function") {
					event.currentTarget.setPointerCapture(event.pointerId);
				}
			}}
			onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
				onTabPointerMove?.(event);
				const activeGesture = gesture.current;
				if (!activeGesture || activeGesture.pointerId !== event.pointerId) return;
				if (!activeGesture.started) {
					const distance = Math.hypot(event.clientX - activeGesture.startX, event.clientY - activeGesture.startY);
					if (distance <= 5) return;
					activeGesture.started = true;
					onDragStart?.(event, id);
				} else {
					onDragMove?.(event);
				}
			}}
			onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
				onTabPointerUp?.(event);
				const activeGesture = gesture.current;
				gesture.current = null;
				release(event);
				if (activeGesture?.started) {
					suppressClick.current = true;
					onDragEnd?.(event);
				}
			}}
			onPointerCancel={(event: ReactPointerEvent<HTMLDivElement>) => {
				onTabPointerUp?.(event);
				const activeGesture = gesture.current;
				gesture.current = null;
				release(event);
				if (activeGesture?.started) {
					suppressClick.current = true;
					onDragEnd?.(event);
				}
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

export function TileWindow({
	tile, focused, subject, library, tabs, activeTabId, groupId,
	onSetActiveTab, onCloseTab, onReorderTab, onTabDragStart, onTabDragMove, onTabDragEnd, onTabFloat, onTabDockOn,
	onFocus, onClose, onCycleWidth, onMoveNewColumn, onStackPrevious,
	onSetState, onOpenTile,
	onTitlePointerDown, onTitlePointerMove, onTitlePointerUp,
	floating, onFloat, onDock, onRaise,
	onResizePointerDown, onResizePointerMove, onResizePointerUp,
	onRaisePointerDown,
}: TileWindowProps) {
	const [menuOpen, setMenuOpen] = useState(false);
	const menuRoot = useRef<HTMLDivElement | null>(null);
	const tabGesture = useRef<{ id: string; pointerId: number; x: number; y: number; started: boolean } | null>(null);
	/** Set by the native dragstart/drop path so the pointerup cannot ALSO float. */
	const tabDragHandled = useRef(false);

	const onTabDown = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
		if (event.button !== 0) return;
		tabDragHandled.current = false;
		tabGesture.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, started: false };
	};
	const onTabMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = tabGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > DRAG_THRESHOLD) gesture.started = true;
	};
	const markNativeDrag = () => {
		// Native drag owns the gesture: cancel any pointer float in flight.
		tabDragHandled.current = true;
		tabGesture.current = null;
	};
	const onTabUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = tabGesture.current;
		tabGesture.current = null;
		if (gesture?.started && !tabDragHandled.current) {
			onTabFloat?.(gesture.id, { x: event.clientX, y: event.clientY }, { x: gesture.x, y: gesture.y });
		}
	};

	useEffect(() => {
		if (!menuOpen) return;
		const dismissOutside = (event: PointerEvent) => {
			if (!menuRoot.current?.contains(event.target as Node)) setMenuOpen(false);
		};
		const dismissEsc = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setMenuOpen(false);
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
	const bodyProps: TileComponentProps = {
		tile,
		focused,
		setState: (partial) => onSetState(tile.id, partial),
		openTile: onOpenTile,
		...(subject ? { subject } : {}),
	};

	const runMenu = (action: (typeof MENU_ITEMS)[number]["action"]) => {
		setMenuOpen(false);
		if (action === "new") onMoveNewColumn();
		else if (action === "stack") onStackPrevious();
		else if (action === "width") onCycleWidth();
		else onClose();
	};

	const handleProps = (edge: FloatEdge) => ({
		role: "separator" as const,
		"aria-label": `Resize floating window ${edge}`,
		"data-testid": floatResizeTestId(edge, tile.id),
		onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => onResizePointerDown?.(event, edge),
		onPointerMove: onResizePointerMove,
		onPointerUp: onResizePointerUp,
		onPointerCancel: onResizePointerUp,
	});

	/** Standalone windows (no TileStrip hit-test) still reorder within their
	 *  own group: the source is removed first, so shift the hovered slot left
	 *  when it sits after the dragged tab. */
	const localTabReorder = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
		const strip = event.currentTarget.parentElement;
		const tabsInDom = Array.from(strip?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? []);
		let at = tabsInDom.length;
		for (let i = 0; i < tabsInDom.length; i++) {
			const rect = tabsInDom[i]!.getBoundingClientRect();
			if (event.clientX < rect.left + rect.width / 2) { at = i; break; }
		}
		const sourceAt = tabs?.findIndex((candidate) => candidate.id === id) ?? -1;
		if (sourceAt >= 0 && sourceAt < at) at--;
		onReorderTab?.(id, Math.max(0, at));
	};

	const showTabs = Boolean(tabs && tabs.length > 1);
	return (
		<>
		<article
			data-testid={`tile-${tile.id}`}
			data-tile-id={tile.id}
			data-group-tab={activeTabId ?? tile.id}
			data-group-id={groupId}
			className={`${styles.tile} ${focused ? styles.focused : ""}`}
			onPointerDown={onFocus}
		>
			{showTabs && (
				<div
					className={styles.tabStrip}
					role="tablist"
					aria-label="Open tabs"
					data-tab-bar-id={groupId ?? tile.id}
					onDragOver={(event) => { if (onTabDockOn) event.preventDefault(); }}
					onDrop={(event) => {
						if (!onTabDockOn) return;
						event.preventDefault();
						// The native drop owns this gesture: a pointerup that
						// arrives afterwards must not also float the tab.
						tabDragHandled.current = true;
						tabGesture.current = null;
						const dragged = event.dataTransfer?.getData("text/tab-id")
							|| event.dataTransfer?.getData("text/plain");
						if (dragged && dragged !== activeTabId) onTabDockOn(dragged, activeTabId ?? tile.id);
					}}
				>
					{tabs!.map((info) => (
						<TabButton
							key={info.id}
							info={info}
							active={activeTabId === info.id}
							onSelect={(id) => onSetActiveTab?.(id)}
							onClose={(id) => onCloseTab?.(id)}
							/* main: pointer-drag reordering within the strip. */
							onDragStart={(event, id) => onTabDragStart?.(event, id)}
							onDragMove={(event) => onTabDragMove?.(event)}
							onDragEnd={(event) => {
								if (onTabDragEnd) onTabDragEnd(event);
								else localTabReorder(event, info.id);
							}}
							/* BH: native dock-on + pointer-drag float-out. */
							onDragBegin={markNativeDrag}
							onTabPointerDown={onTabDown}
							onTabPointerMove={onTabMove}
							onTabPointerUp={onTabUp}
						/>
					))}
				</div>
			)}
			<div
				className={`${styles.titleBar} ${floating ? styles.floatingTitleBar : ""} lh-no-drag`}
				onDoubleClick={() => onDock?.()}
				onPointerDown={(event) => {
					event.preventDefault();
					if (onRaisePointerDown) {
						onRaisePointerDown(event);
						return;
					}
					onFocus();
					event.currentTarget.setPointerCapture(event.pointerId);
					onTitlePointerDown(event, tile.id);
				}}
				onPointerMove={onTitlePointerMove}
				onPointerUp={onTitlePointerUp}
				onPointerCancel={onTitlePointerUp}
			>
				<Icon size={14} className={styles.titleIcon} aria-hidden="true" />
				<span className={styles.title} title={tile.title}>{tile.title}</span>
				<span className={styles.titleSpacer} />
				<button
					type="button"
					className={`${styles.titleButton} ${styles.floatToggle}`}
					aria-label={floating ? "Dock window" : "Float window"}
					title={floating ? "Dock window" : "Float window"}
					onPointerDown={(event) => event.stopPropagation()}
					onClick={floating ? onDock : onFloat}
				>
					{floating
						? <Minimize2Icon size={14} aria-hidden="true" />
						: <Maximize2Icon size={14} aria-hidden="true" />}
				</button>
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
							{MENU_ITEMS.map((item) => (
								<button
									key={item.action}
									type="button"
									role="menuitem"
									className={styles.menuItem}
									onClick={() => runMenu(item.action)}
								>
									{item.label}
								</button>
							))}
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
			<div className={styles.tileBody}>
				{Body ? <Body {...bodyProps} /> : null}
			</div>
		</article>
		{floating && (
			<>
				{EDGE_HANDLES.map(({ edge, className }) => (
					<div key={edge} className={`${styles.floatResizeHandle} ${styles[className]}`} {...handleProps(edge)} />
				))}
				{CORNER_HANDLES.map(({ edge, className }) => (
					<div key={edge} className={`${styles.floatResizeHandle} ${styles.floatResizeCorner} ${styles[className]}`} {...handleProps(edge)} />
				))}
			</>
		)}
	</>
	);
}
