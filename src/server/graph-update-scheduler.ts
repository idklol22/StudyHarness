/**
 * G1 (2026-11-21): the daily graph-update scheduler. Started with the server
 * next to the cloud agent (instrumentation.ts). At most one pass per 24h:
 * check at boot, then hourly. The stamp lives in the data dir
 * (`<data>/graph/last-update.json`) so a restart never re-runs early.
 *
 * An automatic pass happens ONLY when graph.enabled and updateMode ===
 * "daily". Manual mode has no scheduler work at all.
 */
import fs from "node:fs";
import path from "node:path";

import { PATHS } from "../../config.ts";
import { shouldDeferBackgroundWork, type PowerState } from "../core/power.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { effectiveSettings } from "./stores.ts";
import { graphUpdateInFlight, updateGraphNow, type GraphUpdateDeps, type GraphUpdateResult } from "./graph-update.ts";

export const GRAPH_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const HOURLY_MS = 60 * 60 * 1000;

export const LAST_UPDATE_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "last-update.json");
/** T24: written best-effort by Electron main into the same runtime data dir. */
export const POWER_STATE_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "power-state.json");

/** The pure 24h decision (exported for tests): due / not due / disabled /
 *  manual mode. An absent, unparsable or non-positive stamp means "due" —
 *  a first boot or a corrupt stamp must never block updates forever. */
export function graphUpdateDue(
	graph: { enabled: boolean; updateMode: "manual" | "daily" },
	lastUpdateAt: number | null,
	now: number,
): boolean {
	if (!graph.enabled || graph.updateMode !== "daily") return false;
	if (lastUpdateAt === null || !Number.isFinite(lastUpdateAt) || lastUpdateAt <= 0) return true;
	return now - lastUpdateAt >= GRAPH_UPDATE_INTERVAL_MS;
}

/** Read the persisted stamp (epoch ms), or null when absent/corrupt. */
export function readLastGraphUpdate(file: string = LAST_UPDATE_FILE): number | null {
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { lastGraphUpdate?: unknown };
		const value = typeof raw.lastGraphUpdate === "string" ? Date.parse(raw.lastGraphUpdate) : raw.lastGraphUpdate;
		return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
	} catch {
		return null;
	}
}

/** Read the power signal strictly: only the two known strings count. Missing,
 *  corrupt or foreign files give null — never a throw, never a false "battery". */
export function readPowerState(file: string = POWER_STATE_FILE): PowerState | null {
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { state?: unknown };
		return raw?.state === "battery" || raw?.state === "power" ? raw.state : null;
	} catch {
		return null;
	}
}

/** Persist the stamp atomically (crash-safe, the app's store discipline). */
export function writeLastGraphUpdate(at: number, file: string = LAST_UPDATE_FILE): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify({ lastGraphUpdate: new Date(at).toISOString() }, null, "\t")}\n`, { allowInPlaceFallback: true });
}

/** Test seams: `powerFile` points at the power signal, `deps` at the pipeline.
 *  Production callers use the defaults (see startGraphUpdateScheduler). */
export interface DailyGraphUpdateOptions {
	powerFile?: string;
	deps?: GraphUpdateDeps;
	/** Override the graph settings (tests: real user settings must not leak in). */
	graph?: { enabled: boolean; updateMode: "manual" | "daily" };
}

/** One scheduled check. Returns the result when a pass ran, null when it was
 *  not due / disabled / deferred on battery, or (on error) rethrows to the
 *  caller's catch. The stamp is written only after a successful pass — a
 *  failure (or a deferral) retries on the next hourly tick, so the first tick
 *  after AC reconnection runs the overdue pass. */
export async function runDailyGraphUpdate(now: number = Date.now(), opts: DailyGraphUpdateOptions = {}): Promise<GraphUpdateResult | null> {
	const graph = opts.graph ?? effectiveSettings().graph;
	if (!graphUpdateDue(graph, readLastGraphUpdate(), now)) return null;
	if (shouldDeferBackgroundWork(readPowerState(opts.powerFile))) return null;
	// Another trigger already running? Its result is this tick's result too;
	// stamp once, after the shared pass settles.
	const result = await updateGraphNow({}, { deps: opts.deps });
	writeLastGraphUpdate(now);
	return result;
}

// One scheduler per process (instrumentation's register may run more than
// once in dev). Guarded on globalThis like the other registries.
const SCHEDULER = Symbol.for("learnharness.graphUpdateScheduler");
const globals = globalThis as unknown as Record<symbol, { timer: ReturnType<typeof setInterval>; stop: () => void } | undefined>;

/** Start the boot check + hourly ticks. Safe to call twice; a no-op in tests. */
export function startGraphUpdateScheduler(): () => void {
	const existing = globals[SCHEDULER];
	if (existing) return existing.stop;
	if (process.env.NODE_ENV === "test") return () => {};

	const check = () => {
		if (graphUpdateInFlight()) return;
		void runDailyGraphUpdate().catch((error: unknown) => {
			console.error("[graph] daily update failed:", error);
		});
	};
	check(); // startup check
	const timer = setInterval(check, HOURLY_MS);
	timer.unref?.();
	const stop = () => {
		clearInterval(timer);
		if (globals[SCHEDULER]?.stop === stop) delete globals[SCHEDULER];
	};
	globals[SCHEDULER] = { timer, stop };
	return stop;
}
