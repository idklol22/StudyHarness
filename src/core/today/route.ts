/**
 * The `/` route's escape hatch. Only an exact `view=map` redirects to the new
 * graph home at `/subjects`; every other value (absent, empty, wrong case,
 * `map[]`, or repeated values where the first is not exactly `map`) still
 * renders Today. Kept strict and exported so the route can decide before
 * reading any settings.
 */

export type TodayRouteView = "map" | "today";

export function todayViewForParam(raw: string | string[] | undefined): TodayRouteView {
	const value = Array.isArray(raw) ? raw[0] : raw;
	return value === "map" ? "map" : "today";
}
