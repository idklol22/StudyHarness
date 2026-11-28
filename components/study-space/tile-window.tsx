"use client";

/**
 * 03-T142 — one tile window: Chrome-like tab strip (28px, shown only when a
 * group holds more than one tab), focus ring, the registered renderer body,
 * the four-item overflow menu and the pointer-drag handle on its title bar.
 * All layout decisions stay in the parent strip; this component only reports
 * pointer events and asks for the reducer actions it needs.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import {
	FileTextIcon,
	LayersIcon,
	MessageSquareIcon,
	PanelLeftIcon,
	PresentationIcon,
	XIcon,
} from "lucide-react";
import type { Library, OpenTileOptions, Subject, TileComponentProps, TileKind, TileRef } from "@/src/core";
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
	/** Drop a tab from another group onto this tab bar. */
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
}

const MENU_ITEMS = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack with previous", action: "stack" },
	{ label: "Cycle width", action: "width" },
	{ label: "Close", action: "close" },
] as const;

/** One Chrome-style tab: icon + truncated title + close ×, with middle-click
 *  close. A pointer drag past 5px asks the strip to reorder it; the native
 *  dragstart/drop path docks it onto another group's tab bar. */
function TabButton({
	info, active, onSelect, onClose,
	onDragStart, onDragMove, onDragEnd,
}: {
	info: TileRef;
	active: boolean;
	onSelect: (id: string) => void;
	onClose: (id: string) => void;
	/** Pointer-drag reordering of a tab (5px threshold, owned by the strip). */
	onDragStart?: (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => void;
	onDragMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onDragEnd?: (event: ReactPointerEvent<HTMLDivElement>) => void;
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
				// Native drag owns the gesture: stand down the pointer reorder
				// so one drag has one outcome.
				gesture.current = null;
				event.dataTransfer?.setData("text/tab-id", id);
				event.dataTransfer?.setData("text/plain", id);
			}}
			onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
				if (event.button !== 0) return;
				gesture.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
				suppressClick.current = false;
				if (typeof event.currentTarget.setPointerCapture === "function") {
					event.currentTarget.setPointerCapture(event.pointerId);
				}
			}}
			onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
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
				const activeGesture = gesture.current;
				gesture.current = null;
				release(event);
				if (activeGesture?.started) {
					suppressClick.current = true;
					onDragEnd?.(event);
				}
			}}
			onPointerCancel={(event: ReactPointerEvent<HTMLDivElement>) => {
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
	onSetActiveTab, onCloseTab, onReorderTab, onTabDragStart, onTabDragMove, onTabDragEnd, onTabDockOn,
	onFocus, onClose, onCycleWidth, onMoveNewColumn, onStackPrevious,
	onSetState, onOpenTile,
	onTitlePointerDown, onTitlePointerMove, onTitlePointerUp,
}: TileWindowProps) {
	const [menuOpen, setMenuOpen] = useState(false);
	const menuRoot = useRef<HTMLDivElement | null>(null);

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
						/>
					))}
				</div>
			)}
			<div
				className={`${styles.titleBar} lh-no-drag`}
				onPointerDown={(event) => {
					event.preventDefault();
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
	</>
	);
}
