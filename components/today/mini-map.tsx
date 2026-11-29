"use client";

/**
 * T66 — a quiet, non-interactive miniature of the study map. It reads the map
 * API once on mount, folds it through the same knowledge graph as the 3D view,
 * and paints a static canvas. Navigation belongs to the tile that owns this
 * canvas; there is no drag, zoom, hover, animation or local state to persist.
 */

import { useEffect, useRef, useState } from "react";
import { knowledgeGraph, layoutMiniMap, MINI_SMALL_NODE_ALPHA, type KnowledgeGraphData, type StudyMap } from "@/src/core";
import styles from "./widget-rail.module.css";

const LABEL_LENGTH = 14;

/** Canvas cannot resolve `var(...)`, so read the live theme token with a safe fallback. */
function cssVar(name: string, fallback: string): string {
	if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return fallback;
	return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function truncate(label: string): string {
	return label.length > LABEL_LENGTH ? `${label.slice(0, LABEL_LENGTH - 1)}…` : label;
}

export function MiniMap() {
	const [graph, setGraph] = useState<KnowledgeGraphData | null>(null);
	const [size, setSize] = useState({ width: 0, height: 0 });
	const [themeVersion, setThemeVersion] = useState(0);
	const holder = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const controller = new AbortController();
		let live = true;
		fetch("/api/study/map", { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error("Map request failed.");
				return (await response.json()) as { map?: StudyMap };
			})
			.then((payload) => {
				if (!live) return;
				const map = payload?.map;
				setGraph(map && Array.isArray(map.subjects) && map.subjects.length > 0 ? knowledgeGraph(map) : null);
			})
			.catch(() => { if (live) setGraph(null); });
		return () => { live = false; controller.abort(); };
	}, []);

	useEffect(() => {
		const element = holder.current;
		if (!element) return;
		const measure = () => {
			const width = element.clientWidth || 0;
			const height = element.clientHeight || 0;
			setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	// Theme tokens are read at paint time; repaint when <html> theme attributes change.
	useEffect(() => {
		if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
		const observer = new MutationObserver(() => setThemeVersion((version) => version + 1));
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		const element = canvas.current;
		if (!element || !graph || size.width < 1 || size.height < 1) return;
		const context = element.getContext("2d");
		if (!context) return;
		const dpr = Math.min(typeof window === "undefined" ? 1 : (window.devicePixelRatio || 1), 2);
		const pixelWidth = Math.round(size.width * dpr);
		const pixelHeight = Math.round(size.height * dpr);
		if (element.width !== pixelWidth) element.width = pixelWidth;
		if (element.height !== pixelHeight) element.height = pixelHeight;
		element.style.width = `${size.width}px`;
		element.style.height = `${size.height}px`;
		context.setTransform(dpr, 0, 0, dpr, 0, 0);
		context.clearRect(0, 0, size.width, size.height);

		const layout = layoutMiniMap(graph, size.width, size.height, { mode: "mini" });
		const edgeColor = cssVar("--color-border-strong", "currentColor");
		const foreground = cssVar("--color-foreground", "currentColor");
		const muted = cssVar("--color-muted-foreground", "currentColor");
		const background = cssVar("--color-background", "currentColor");
		const font = cssVar("--font-ui", "sans-serif");

		context.lineWidth = 1;
		context.strokeStyle = edgeColor;
		context.globalAlpha = 0.35;
		for (const edge of layout.edges) {
			context.beginPath();
			context.moveTo(edge.x1, edge.y1);
			context.lineTo(edge.x2, edge.y2);
			context.stroke();
		}
		context.globalAlpha = 1;

		context.font = `10px ${font}`;
		context.textAlign = "center";
		context.textBaseline = "top";
		for (const node of layout.nodes) {
			context.globalAlpha = node.kind === "subject" ? 1 : MINI_SMALL_NODE_ALPHA;
			context.beginPath();
			context.arc(node.x, node.y, node.r, 0, 2 * Math.PI);
			context.fillStyle = node.kind === "subject" ? foreground : muted;
			context.fill();
		}
		context.globalAlpha = 1;

		// Paint a theme-token halo behind the glyphs so labels read over dots.
		context.strokeStyle = background;
		context.lineWidth = 3;
		context.miterLimit = 2;
		if ("paintOrder" in context) context.paintOrder = "stroke";
		context.fillStyle = foreground;
		for (const node of layout.nodes) {
			if (node.showLabel !== true) continue;
			const hx = Math.min(LABEL_LENGTH, node.label.length) * 5.2 / 2;
			const text = truncate(node.label);
			const x = node.labelX ?? node.x;
			const y = node.labelY ?? node.y + node.r + 2;
			context.strokeText(text, x, y, 2 * hx);
			context.fillText(text, x, y, 2 * hx);
		}
	}, [graph, size.width, size.height, themeVersion]);

	return (
		<div ref={holder} data-testid="mini-map" className={`${styles.miniMap} flex items-center justify-center`}>
			{graph ? (
				<canvas ref={canvas} aria-hidden="true" className="pointer-events-none block size-full" />
			) : (
				<span className="text-[13px] text-muted-foreground">—</span>
			)}
		</div>
	);
}
