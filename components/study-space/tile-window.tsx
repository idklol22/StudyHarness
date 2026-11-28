"use client";

/**
 * 03-T125 — one tile window: chrome, focus ring, the registered renderer body,
 * the four-item overflow menu and the pointer-drag handle on its title bar.
 * All layout decisions stay in the parent strip; this component only reports
 * pointer events and asks for the reducer actions it needs.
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
	onResizePointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onResizePointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onResizePointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onRaisePointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

const MENU_ITEMS = [
	{ label: "Move to new column", action: "new" },
	{ label: "Stack with previous", action: "stack" },
	{ label: "Cycle width", action: "width" },
	{ label: "Close", action: "close" },
] as const;

export function TileWindow({
	tile, focused, subject, library,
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

	return (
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
			{floating && (
				<div
					className={styles.floatResizeGrip}
					role="separator"
					aria-label="Resize floating window"
					data-testid={`float-resize-${tile.id}`}
					onPointerDown={onResizePointerDown}
					onPointerMove={onResizePointerMove}
					onPointerUp={onResizePointerUp}
					onPointerCancel={onResizePointerUp}
				/>
			)}
		</article>
	);
}
