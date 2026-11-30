"use client";

/**
 * T133 — the subject-file image viewer. Same full-screen layer, scrim and
 * Escape/backdrop close as the image lightbox and the figure card, with wheel
 * zoom about the pointer and drag-to-pan added on top.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MinusIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function ImageViewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
	const [zoom, setZoom] = useState(1);
	const [offset, setOffset] = useState({ x: 0, y: 0 });
	const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") { event.preventDefault(); onClose(); }
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const zoomAt = useCallback((next: number, clientX?: number, clientY?: number) => {
		const target = clamp(next, MIN_ZOOM, MAX_ZOOM);
		setZoom((old) => {
			if (target <= MIN_ZOOM) setOffset({ x: 0, y: 0 });
			else if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
				// The point under the pointer stays put: with transform-origin at
				// the centre, offset_new = pointer - (ratio) * (pointer - offset_old).
				const rect = document.body.getBoundingClientRect();
				const px = clientX! - (rect.left + window.innerWidth / 2);
				const py = clientY! - (rect.top + window.innerHeight / 2);
				setOffset((prev) => ({ x: px - (target / old) * (px - prev.x), y: py - (target / old) * (py - prev.y) }));
			}
			return target;
		});
	}, []);

	const reset = () => { setZoom(1); setOffset({ x: 0, y: 0 }); };

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Image preview"
			data-testid="image-viewer"
			className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden"
			style={{ background: "var(--lh-scrim)" }}
			onClick={onClose}
			onWheel={(event) => {
				event.preventDefault();
				zoomAt(zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX, event.clientY);
			}}
		>
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				src={src}
				alt={alt}
				draggable={false}
				data-testid="image-viewer-image"
				className={`max-w-[92vw] max-h-[88vh] object-contain ${zoom > 1 ? "cursor-grab" : "cursor-zoom-in"}`}
				style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`, touchAction: "none" }}
				onClick={(event) => event.stopPropagation()}
				onPointerDown={(event) => {
					if (zoom <= 1) return;
					event.stopPropagation();
					drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
					(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
				}}
				onPointerMove={(event) => {
					const start = drag.current;
					if (!start) return;
					setOffset({ x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y });
				}}
				onPointerUp={(event) => {
					drag.current = null;
					(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
				}}
				// An interrupted gesture (touch cancel, lost capture, pointer
				// released outside the window) must not leave the viewer panning.
				onPointerCancel={() => { drag.current = null; }}
				onLostPointerCapture={() => { drag.current = null; }}
			/>
			<div className="absolute right-4 top-4 flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
				<button
					type="button"
					aria-label="Zoom out"
					title="Zoom out"
					onClick={() => zoomAt(zoom / 1.25)}
					className="rounded-md border border-border bg-card p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				><MinusIcon className="size-4" aria-hidden /></button>
				<button
					type="button"
					aria-label="Zoom in"
					title="Zoom in"
					onClick={() => zoomAt(zoom * 1.25)}
					className="rounded-md border border-border bg-card p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				><PlusIcon className="size-4" aria-hidden /></button>
				<button
					type="button"
					aria-label="Reset zoom"
					title="Reset zoom"
					onClick={reset}
					className="rounded-md border border-border bg-card p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				><RotateCcwIcon className="size-4" aria-hidden /></button>
				<button
					type="button"
					aria-label="Close image"
					title="Close"
					onClick={onClose}
					className="rounded-md border border-border bg-card p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				><XIcon className="size-4" aria-hidden /></button>
			</div>
		</div>
	);
}
