"use client";

/**
 * T167 — route navigation with an optimistic rail highlight, a short
 * cross-fade where the platform supports it, and a small presence cache so
 * a visited main route is never blank or re-fetched when you go back.
 *
 * `navigate` returns true when it took over the navigation, so the caller can
 * preventDefault on a plain left click. Modified clicks fall through to the
 * browser (new tab/window still work). The View Transitions helper is a no-op
 * on platforms without the API, so navigation never waits on it.
 */
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { runViewTransition } from "@/lib/view-transition";

/** The always-mounted doors the rail can prefetch at startup. */
export const MAIN_ROUTES = ["/", "/subjects", "/workspace"] as const;

export interface RouteTransition {
	/** Path the rail should highlight before the new route commits. */
	pending: string | null;
	navigate: (href: string) => boolean;
}

export function useRouteTransition(): RouteTransition {
	const router = useRouter();
	const pathname = usePathname();
	const [pending, setPending] = useState<string | null>(null);

	useEffect(() => { setPending(null); }, [pathname]);

	// Warm the static shell of every main route once, at startup. Subsequent
	// clicks only have to commit a cached tree, never wait on the network.
	useEffect(() => {
		for (const href of MAIN_ROUTES) {
			try { router.prefetch(href); } catch { /* the route stays usable */ }
		}
	}, [router]);

	const navigate = useCallback((href: string): boolean => {
		if (href === pathname || pending === href) return false;
		setPending(href);
		runViewTransition(() => router.push(href));
		return true;
	}, [pathname, pending, router]);

	return { pending, navigate };
}

/** Modifiers mean "let the browser handle it" (open in new tab, etc.). */
export function isPlainLeftClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * Keep every visited route mounted, hidden and animation-paused. The active
 * tree is rendered immediately from the router; inactive trees are the exact
 * React nodes the router handed us last time they were active, so going back
 * restores scroll position, local state and already-fetched data in the same
 * frame — no refetch, no blank panel, no skeleton.
 */
export function RoutePresence({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const cache = useRef<Map<string, ReactNode>>(new Map());
	// Store the newest tree during render: a streaming update for the current
	// route must replace the cached one before the next navigation happens.
	cache.current.set(pathname, children);
	const paths = [...cache.current.keys()];
	return (
		<>
			{paths.map((path) => {
				const active = path === pathname;
				return (
					<div
						key={path}
						data-lh-route={path}
						className={active ? "contents" : "lh-route-paused"}
						hidden={!active}
						aria-hidden={!active || undefined}
						inert={!active || undefined}
					>
						{active ? children : cache.current.get(path)}
					</div>
				);
			})}
		</>
	);
}
