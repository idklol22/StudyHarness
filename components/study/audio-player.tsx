"use client";

/**
 * T133 — a compact inline audio bar for filed voice notes. One shared
 * AudioContext decodes the served bytes into a waveform; a decode failure just
 * leaves a plain seek bar (never an error banner). Range support on the served
 * URL is what makes Safari/Electron seeking work.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PauseIcon, PlayIcon } from "lucide-react";

let sharedContext: AudioContext | null = null;
function audioContext(): AudioContext | null {
	if (typeof window === "undefined") return null;
	const Ctor = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
		?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!Ctor) return null;
	return sharedContext ??= new Ctor();
}

const mmss = (seconds: number): string => {
	const n = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
	return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
};

const BARS = 80;

function peaksOf(buffer: AudioBuffer): number[] {
	const data = buffer.getChannelData(0);
	const step = Math.max(1, Math.floor(data.length / BARS));
	const peaks: number[] = [];
	for (let i = 0; i < BARS; i++) {
		let max = 0;
		const from = i * step;
		for (let j = from; j < Math.min(data.length, from + step); j++) max = Math.max(max, Math.abs(data[j] ?? 0));
		peaks.push(max);
	}
	const top = Math.max(0.01, ...peaks);
	return peaks.map((p) => Math.max(0.06, p / top));
}

export interface AudioPlayerProps {
	src: string;
	name: string;
	durationSec?: number;
	transcript?: string;
	/** Wider card when the audio file itself is opened from the Files tab. */
	wide?: boolean;
	/** A missing served file is replaced by a muted line rather than an audio bar. */
	onError?: () => void;
}

export function AudioPlayer({ src, name, durationSec, transcript, wide = false, onError }: AudioPlayerProps) {
	const audio = useRef<HTMLAudioElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const root = useRef<HTMLDivElement>(null);
	const [playing, setPlaying] = useState(false);
	const [time, setTime] = useState(0);
	const [duration, setDuration] = useState(Number.isFinite(durationSec) ? Math.max(0, durationSec!) : 0);
	const [rate, setRate] = useState(1);
	const [peaks, setPeaks] = useState<number[] | null>(null);

	useEffect(() => {
		let cancelled = false;
		setPeaks(null);
		if (!src) return;
		void (async () => {
			try {
				const ctx = audioContext();
				if (!ctx || typeof fetch !== "function") return;
				const response = await fetch(src);
				if (!response.ok) return;
				const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
				if (!cancelled) setPeaks(peaksOf(buffer));
			} catch {
				// Undecodable or unavailable bytes: the plain seek bar stays.
			}
		})();
		return () => { cancelled = true; };
	}, [src]);

	useEffect(() => {
		const el = canvas.current;
		if (!el || !peaks) return;
		const width = el.clientWidth || 240;
		const height = 14;
		const dpr = typeof window === "undefined" ? 1 : (window.devicePixelRatio || 1);
		el.width = Math.max(1, Math.floor(width * dpr));
		el.height = Math.max(1, Math.floor(height * dpr));
		const ctx = el.getContext("2d");
		if (!ctx) return;
		ctx.scale(dpr, dpr);
		ctx.clearRect(0, 0, width, height);
		const styles = typeof window === "undefined" ? null : window.getComputedStyle(root.current ?? document.body);
		const idle = styles?.getPropertyValue("--muted-foreground").trim() || "currentColor";
		const played = styles?.getPropertyValue("--primary").trim() || "currentColor";
		const progress = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
		const barWidth = width / peaks.length;
		peaks.forEach((peak, i) => {
			const h = Math.max(2, Math.min(height, peak * height));
			ctx.fillStyle = i / peaks.length <= progress ? played : idle;
			ctx.fillRect(i * barWidth, (height - h) / 2, Math.max(1, barWidth - 1), h);
		});
	}, [duration, peaks, time]);

	const toggle = useCallback(() => {
		if (typeof window === "undefined") return;
		const el = audio.current;
		if (!el || typeof el.play !== "function") return;
		// The same button is Pause while playing: play() alone could never stop it.
		if (!el.paused) { el.pause(); setPlaying(false); return; }
		const played = el.play();
		if (played && typeof played.then === "function") void played.then(() => setPlaying(true)).catch(() => setPlaying(false));
		else setPlaying(true);
	}, []);

	const seek = useCallback((to: number) => {
		const el = audio.current;
		if (!el) return;
		const known = Number.isFinite(duration) && duration > 0 ? duration : Number(el.duration);
		const next = Math.max(0, Math.min(Number.isFinite(known) ? known : 0, to));
		el.currentTime = Number.isFinite(next) ? next : 0;
		setTime(el.currentTime);
	}, [duration]);

	return (
		<div className={wide ? "w-full" : "w-full max-w-full"} data-testid="audio-player">
			<div
				ref={root}
				tabIndex={0}
				role="group"
				aria-label={`Audio: ${name}`}
				data-testid="audio-bar"
				onKeyDown={(event) => {
					const target = event.target as HTMLElement | null;
					if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA" || target.tagName === "BUTTON")) return;
					if (event.key === " " || event.key === "Spacebar") { event.preventDefault(); toggle(); }
					else if (event.key === "ArrowLeft") { event.preventDefault(); seek(time - 5); }
					else if (event.key === "ArrowRight") { event.preventDefault(); seek(time + 5); }
				}}
				className="flex h-11 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2 outline-none focus-visible:ring-1 focus-visible:ring-ring max-sm:h-auto max-sm:py-2"
			>
				<button
					type="button"
					aria-label={playing ? "Pause" : "Play"}
					data-testid="audio-play"
					onClick={toggle}
					className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
				>
					{playing ? <PauseIcon className="size-4" aria-hidden="true" /> : <PlayIcon className="size-4" aria-hidden="true" />}
				</button>
				<div className="relative flex h-3.5 min-w-0 flex-1 basis-16 items-center max-sm:basis-full">
					<div className="relative h-px w-full bg-border">
						{peaks && (
							<canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-3.5 w-full" />
						)}
					</div>
					<input
						type="range"
						aria-label="Seek"
						data-testid="audio-seek"
						min={0}
						max={duration || 0}
						step={0.1}
						value={Math.min(time, duration || 0)}
						onChange={(event) => seek(Number(event.target.value))}
						className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"
					/>
				</div>
				<span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-testid="audio-time">
					{mmss(time)} / {mmss(duration)}
				</span>
				<select
					aria-label="Playback speed"
					data-testid="audio-speed"
					value={rate}
					onChange={(event) => {
						const next = Number(event.target.value);
						setRate(next);
						if (audio.current) audio.current.playbackRate = next;
					}}
					className="h-11 shrink-0 rounded-md border border-border bg-card px-1 text-xs text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
				>
					{[1, 1.25, 1.5, 2].map((value) => <option key={value} value={value}>{value}×</option>)}
				</select>
			</div>
			<audio
				ref={audio}
				preload="metadata"
				src={src}
				aria-hidden="true"
				className="hidden"
				onLoadedMetadata={(event) => {
					const d = event.currentTarget.duration;
					if (Number.isFinite(d) && d > 0) setDuration(d);
				}}
				onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
				onEnded={() => setPlaying(false)}
				onPause={() => setPlaying(false)}
				onError={() => onError?.()}
			>
				<source src={src} />
			</audio>
			{transcript && (
				<details className="mt-2 text-[13px] text-muted-foreground" data-testid="audio-transcript">
					<summary className="cursor-pointer focus-visible:ring-1 focus-visible:ring-ring">Transcript</summary>
					<p className="mt-1 whitespace-pre-wrap leading-[1.6]">{transcript}</p>
				</details>
			)}
		</div>
	);
}
