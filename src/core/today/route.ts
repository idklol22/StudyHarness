/**
 * The `/` route's escape hatch. Only an exact `view=map` keeps the old graph
 * home; every other value (absent, empty, wrong case, `map[]`, or repeated
 * values where the first is not exactly `map`) falls back to Today.
 */

export type TodayRouteView = "map" | "today";

export function todayViewForParam(raw: string | string[] | undefined): TodayRouteView {
	const value = Array.isArray(raw) ? raw[0] : raw;
	return value === "map" ? "map" : "today";
}
