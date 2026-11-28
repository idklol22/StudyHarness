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
	GripVerticalIcon,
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
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onTitlePointerDown?: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
	onTitlePointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onTitlePointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

const MENU_ITEMS = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack with previous", action: "stack" },
	{ label: "Cycle width", action: "width" },
	{ label: "Close", action: "close" },
] as const;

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
			role="tab"
			aria-selected={active}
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

export function TileWindow({
	tile, focused, subject, library, tabs, activeTabId, groupId,
	onSetActiveTab, onCloseTab, onTabDockOn,
	onWorkspaceTabDown, onWorkspaceWindowDown, nativeDrag,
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

	const showTabs = Boolean(tabs && tabs.length > 1);
	return (
		<>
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
					className={styles.tabStrip}
					role="tablist"
					aria-label="Open tabs"
					data-tab-bar-id={groupId ?? tile.id}
					data-dnd-tabbar
					data-group-id={groupId ?? tile.id}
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
			<div className={styles.tileBody} data-dnd-tile-body>
				{Body ? <Body {...bodyProps} /> : null}
			</div>
		</article>
	</>
	);
}
