/**
 * T24 (2026-11-21): the power-state seam. Pure and browser-safe — no node
 * imports, no timers, no DOM. The desktop main process supplies the Electron
 * `powerMonitor` reading; browser-only runs fall back to the Battery API.
 *
 * The state deliberately has nothing to do with the theme scene's ≤20%
 * low-battery rule: ANY discharging battery means "battery" here, because the
 * goal is to spend less work whenever the device is off AC, not only when it
 * is nearly empty.
 */

export type PowerState = "battery" | "power";

/** The two possible sources, with the Electron monitor taking precedence. */
export interface PowerSource {
	monitor?: PowerState | null;
	battery?: { charging: boolean } | null;
}

/** Electron monitor wins; else the battery; else full power (unchanged behaviour). */
export function resolvePowerState(src: PowerSource): PowerState {
	if (src.monitor === "battery" || src.monitor === "power") return src.monitor;
	if (src.battery && src.battery.charging === false) return "battery";
	return "power";
}

/** The graph's render resolution: clamp to [0.5, 2], then cap at 1 on battery.
 *  `userRatio` is a pure seam for the separate 0.5–2× resolution setting
 *  (Lane D T15) — it is intentionally not a user setting in this task. */
export function effectiveGraphPixelRatio(
	dpr: number,
	state: PowerState,
	userRatio?: number,
	/** Tauri's WebView2 reports CSS pixels differently from Electron; render at
	 *  full HiDPI resolution there so the 3D map isn't visibly soft. */
	tauri = false,
): number {
	const cap = tauri ? 2 : 1.5;
	const normal = Math.min(2, Math.max(0.5, userRatio ?? Math.min(dpr, cap)));
	return state === "battery" ? Math.min(normal, 1) : normal;
}

/** Only a discharging device defers background work; null/unknown never does. */
export function shouldDeferBackgroundWork(state: PowerState | null): boolean {
	return state === "battery";
}
