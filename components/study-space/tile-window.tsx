"use client";

/**
 * 03-T125 — one tile window: chrome, focus ring, the registered renderer body,
 * the four-item overflow menu and the pointer-drag handle on its title bar.
 * All layout decisions stay in the parent strip; this component only reports
 * pointer events and asks for the reducer actions it needs.
 *
 * T140 — a floating tile exposes eight resize handles (4 edges + 4 corners)
 * inside the floating shell; each reports its direction to the shell.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
	FileTextIcon,
	LayersIcon,
	MessageSquareIcon,
	PanelLeftIcon,
	PresentationIcon,
	XIcon,
} from "lucide-react";
import type { FloatEdge, OpenTileOptions, Subject, TileComponentProps, TileKind, TileRef } from "@/src/core";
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

const MENU_ITEMS = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack with previous", action: "stack" },
	{ label: "Cycle width", action: "width" },
	{ label: "Close", action: "close" },
] as const;

export function TileWindow({
	tile, focused, subject,
	onFocus, onClose, onCycleWidth, onMoveNewColumn, onStackPrevious,
	onSetState, onOpenTile,
	onTitlePointerDown, onTitlePointerMove, onTitlePointerUp,
	floating, onDock, onRaise, onRaisePointerDown,
	onResizePointerDown, onResizePointerMove, onResizePointerUp,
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

	const handleProps = (edge: FloatEdge) => ({
		role: "separator" as const,
		"aria-label": `Resize floating window ${edge}`,
		"data-testid": floatResizeTestId(edge, tile.id),
		onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => onResizePointerDown?.(event, edge),
		onPointerMove: onResizePointerMove,
		onPointerUp: onResizePointerUp,
		onPointerCancel: onResizePointerUp,
	});

	return (
		<>
		<article
			data-testid={`tile-${tile.id}`}
			data-tile-id={tile.id}
			className={`${styles.tile} ${focused ? styles.focused : ""}`}
			onPointerDown={onFocus}
		>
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
