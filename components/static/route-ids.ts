"use client";

/**
 * Client-side half of the static export rewrite: the HTML was prerendered
 * with `_` params, so the real ids must come from the address bar, never from
 * the baked params. The first render (build server AND hydration) uses the
 * same empty location, then a mount effect seeds the real URL. Effects that
 * decide to redirect wait for `ready` so they never act on the empty value.
 */
import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { routeIdsFromPathname } from "@/src/static-routes";

interface BrowserLocation {
	pathname: string;
	search: string;
	/** True only after the browser URL has replaced the prerendered value. */
	ready: boolean;
}

const EMPTY_LOCATION: BrowserLocation = { pathname: "/", search: "", ready: false };

function readLocation(): BrowserLocation {
	if (typeof window === "undefined") return EMPTY_LOCATION;
	return { pathname: window.location.pathname || "/", search: window.location.search, ready: true };
}

/** The real browser location, with a stable empty value for hydration. */
export function useBrowserLocation(): BrowserLocation {
	const routerPathname = usePathname();
	const [location, setLocation] = useState<BrowserLocation>(EMPTY_LOCATION);
	const sync = useCallback(() => setLocation(readLocation()), []);
	useEffect(() => {
		sync();
		if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
		window.addEventListener("popstate", sync);
		return () => window.removeEventListener("popstate", sync);
	}, [sync, routerPathname]);
	return location;
}

/** Query strings without useSearchParams (which would blank the export). */
export function useQueryString(): string {
	return useBrowserLocation().search;
}

interface RouteIdsResult {
	ids: Record<string, string> | null;
	ready: boolean;
}

/** Ids plus the hydration gate: a caller must not redirect while `ready` is false. */
export function useRouteIdsState(template: string): RouteIdsResult {
	const location = useBrowserLocation();
	return {
		ids: location.ready ? routeIdsFromPathname(location.pathname, template) : null,
		ready: location.ready,
	};
}

export function useRouteIds(template: string): Record<string, string> | null {
	return useRouteIdsState(template).ids;
}

export function useRouteId(template: string, param: string): string | null {
	return useRouteIds(template)?.[param] ?? null;
}
