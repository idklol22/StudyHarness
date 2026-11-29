"use client";

/**
 * 01-T116 — the water clock. A two-buffer height-field ripple shaded over a
 * vertical gradient derived from the theme tokens, with the time and date on
 * frosted-glass text at the bottom-left. Ported from LetCode's pond.js; every
 * canvas colour comes from cssVar / parseCssColor via the shared hook.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { formatDateTile } from "@/src/core";
import styles from "../widget-rail.module.css";
import { useAnimatedCanvas, type WidgetColors } from "./shared";

type Field = { cur: Float32Array; nxt: Float32Array; img: ImageData | null; rows: WidgetColors["bg"][]; w: number; h: number; colorKey: string };
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

function clockText(now: Date): string {
	const parts = timeFormat.formatToParts(now);
	const hour = parts.find((part) => part.type === "hour")?.value ?? "";
	const minute = parts.find((part) => part.type === "minute")?.value ?? "";
	const period = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
	return `${hour}:${minute}${period ? ` ${period.toLowerCase()}` : ""}`;
}

export function PondWidget({ date }: { date: string }) {
	const host = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const energy = useRef(0);
	const field = useRef<Field>({ cur: new Float32Array(1), nxt: new Float32Array(1), img: null, rows: [], w: 0, h: 0, colorKey: "" });
	const [time, setTime] = useState(() => clockText(new Date()));

	/** Paint one buffer at buffer resolution; the hook owns the single rAF loop. */
	const paint = useCallback((g: CanvasRenderingContext2D, w: number, h: number, _t: number, colors: WidgetColors): void => {
		const f = field.current;
		const colorKey = `${colors.bg.join()}|${colors.accent.join()}`;
		if (w !== f.w || h !== f.h || colorKey !== f.colorKey) {
			f.w = w;
			f.h = h;
			f.colorKey = colorKey;
			f.cur = new Float32Array(w * h);
			f.nxt = new Float32Array(w * h);
			f.img = g.createImageData(w, h);
			f.rows = Array.from({ length: h }, (_, y) => {
				const t = h > 1 ? y / (h - 1) : 0;
				const k = t * t * (3 - 2 * t); // smoothstep: the accent wash sits at the top
				return [0, 1, 2].map((i) => clamp(
					colors.accent[i]! + (colors.bg[i]! - colors.accent[i]!) * k,
					0, 255,
				)) as unknown as WidgetColors["bg"];
			});
		}
		// Classic two-buffer wave equation with damping.
		let sum = 0;
		for (let y = 1; y < h - 1; y += 1) {
			const offset = y * w;
			for (let x = 1; x < w - 1; x += 1) {
				const i = offset + x;
				const v = ((f.cur[i - 1]! + f.cur[i + 1]! + f.cur[i - w]! + f.cur[i + w]!) * 0.5 - f.nxt[i]!) * 0.978;
				f.nxt[i] = v;
				sum += v < 0 ? -v : v;
			}
		}
		const swap = f.cur;
		f.cur = f.nxt;
		f.nxt = swap;
		energy.current = sum / Math.max(1, w * h);

		if (!f.img || f.img.width !== w || f.img.height !== h) return;
		const d = f.img.data;
		const light = w <= 360 ? 0.7 : 0.32;
		for (let y = 0; y < h; y += 1) {
			const row = f.rows[y] ?? colors.bg;
			for (let x = 0; x < w; x += 1) {
				const i = y * w + x;
				const sx = x > 0 && x < w - 1 ? f.cur[i - 1]! - f.cur[i + 1]! : 0;
				const sy = y > 0 && y < h - 1 ? f.cur[i - w]! - f.cur[i + w]! : 0;
				const shine = (sx * 0.55 + sy) * light;
				const o = i * 4;
				d[o] = row[0] + shine;
				d[o + 1] = row[1] + shine;
				d[o + 2] = row[2] + shine * 1.05;
				d[o + 3] = 255;
			}
		}
		g.putImageData(f.img, 0, 0);
	}, []);

	const buffer = useAnimatedCanvas(host, canvas, {
		fps: 30,
		scale: (cssWidth) => (cssWidth <= 360 ? 1 : 2),
		paint,
		energyRef: energy,
		settle: true,
	});

	/** Coordinates and radii are CSS px; the buffer uses the hook's chosen scale. */
	const drop = useCallback((cssX: number, cssY: number, radiusCss: number, strength: number) => {
		const canvasEl = canvas.current;
		const hostEl = host.current;
		if (!canvasEl || !hostEl) return;
		const rect = hostEl.getBoundingClientRect();
		const scale = rect.width > 0 && Number.isFinite(rect.width) ? canvasEl.width / rect.width : 1;
		const f = field.current;
		if (f.w < 2 || f.h < 2) return;
		const px = Math.round(cssX * scale);
		const py = Math.round(cssY * scale);
		const r = Math.max(1, Math.round(radiusCss * scale));
		for (let dy = -r; dy <= r; dy += 1) {
			for (let dx = -r; dx <= r; dx += 1) {
				const x = px + dx;
				const y = py + dy;
				const dist = Math.sqrt(dx * dx + dy * dy);
				if (x < 1 || y < 1 || x >= f.w - 1 || y >= f.h - 1 || dist > r) continue;
				f.cur[y * f.w + x]! -= strength * (0.5 + 0.5 * Math.cos(Math.PI * dist / r));
			}
		}
		energy.current = Math.max(1, strength / 100);
		buffer.requestFrame();
	}, [buffer]);

	const clickAt = useCallback((clientX: number, clientY: number) => {
		const rect = host.current?.getBoundingClientRect();
		if (!rect) return;
		drop(clientX - rect.left, clientY - rect.top, 3, 95);
	}, [drop]);

	// Clock text changes on the minute boundary; the calendar date comes from the prop.
	useEffect(() => {
		let timer = 0;
		const tick = (): void => {
			setTime(clockText(new Date()));
			const now = new Date();
			timer = window.setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
		};
		timer = window.setTimeout(tick, 60000 - (new Date().getSeconds() * 1000 + new Date().getMilliseconds()) + 50);
		return () => window.clearTimeout(timer);
	}, []);

	// An occasional drop every 8–16s while the tile can animate. One timer chain.
	useEffect(() => {
		let timer = 0;
		const schedule = (): void => {
			timer = window.setTimeout(() => {
				const el = canvas.current;
				const rect = host.current?.getBoundingClientRect();
				if (buffer.canAnimate && el && rect && rect.width > 0 && el.width > 1 && el.height > 1) {
					// drop() takes CSS pixels; it converts with the live buffer scale.
					drop(Math.random() * rect.width, rect.height * (0.25 + Math.random() * 0.6), 2 + Math.random(), 45 + Math.random() * 30);
				}
				schedule();
			}, 8000 + Math.random() * 8000);
		};
		schedule();
		return () => window.clearTimeout(timer);
	}, [buffer.canAnimate, drop]);

	const dateText = formatDateTile(date);
	return (
		<div
			ref={host}
			tabIndex={0}
			role="button"
			aria-label={`Water clock, ${time}. Press to make a ripple.`}
			onClick={(event) => clickAt(event.clientX, event.clientY)}
			onKeyDown={(event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				const rect = host.current?.getBoundingClientRect();
				if (rect) drop(rect.width / 2, rect.height / 2, 3, 95);
			}}
			className="absolute inset-0 min-w-0 min-h-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
		>
			<canvas ref={canvas} aria-hidden="true" className={`${styles.widgetCanvas ?? ""} absolute inset-0 block size-full`} />
			{!buffer.ready && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground">—</span>}
			<div className={`${styles.pondGlass ?? ""} pointer-events-none absolute bottom-[14px] left-[14px] flex flex-col`}>
				<span className="text-[24px] font-semibold leading-none text-foreground">{time}</span>
				<span className="text-[11px] text-muted-foreground">{dateText.day} {dateText.month}</span>
			</div>
		</div>
	);
}
