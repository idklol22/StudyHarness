"use client";

/** Client-side half of the static export rewrite: the HTML was prerendered
 * with `_` params, so the real ids must come from the address bar, never from
 * the baked params (and never from a server `await params`). */
import { usePathname } from "next/navigation";
import { routeIdsFromPathname } from "@/src/static-routes";

export function useRouteIds(template: string): Record<string, string> | null {
	const pathname = usePathname() || "/";
	return routeIdsFromPathname(pathname, template);
}

export function useRouteId(template: string, param: string): string | null {
	return useRouteIds(template)?.[param] ?? null;
}
