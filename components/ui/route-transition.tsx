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
 *
 * The highlight is flushed synchronously BEFORE the transition starts, and
 * the update handed to `startViewTransition` returns a promise that settles
 * when the router commits the new pathname. Without both, the browser would
 * snapshot the old rail and the outgoing page, then pop the new page in
 * after the cross-fade had already finished.
 */
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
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
	/** Resolves the promise the view transition waits on, once per navigation. */
	const commitResolve = useRef<(() => void) | null>(null);
	const pendingRef = useRef<string | null>(null);

	useEffect(() => {
		pendingRef.current = null;
		setPending(null);
		const resolve = commitResolve.current;
		commitResolve.current = null;
		resolve?.();
	}, [pathname]);

	// A superseded or abandoned navigation must never leave a transition
	// waiting for a pathname that will never arrive.
	useEffect(() => () => { commitResolve.current?.(); }, []);

	// Warm the static shell of every main route once, at startup. Subsequent
	// clicks only have to commit a cached tree, never wait on the network.
	useEffect(() => {
		for (const href of MAIN_ROUTES) {
			try { router.prefetch(href); } catch { /* the route stays usable */ }
		}
	}, [router]);

	const navigate = useCallback((href: string): boolean => {
		if (href === pathname || pendingRef.current === href) return false;
		// React batches setState; flushSync paints the destination highlight
		// in THIS frame so it is part of the browser's "old" snapshot.
		flushSync(() => setPending(href));
		pendingRef.current = href;
		commitResolve.current?.();
		const committed = new Promise<void>((resolve) => { commitResolve.current = resolve; });
		runViewTransition(() => {
			router.push(href);
			// router.push returns void: without this promise the API takes its
			// "new" snapshot before Next has committed the destination.
			return committed;
		});
		return true;
	}, [pathname, router]);

	return { pending, navigate };
}

/** Modifiers mean "let the browser handle it" (open in new tab, etc.). */
export function isPlainLeftClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * Keep every visited route mounted, hidden and animation-paused. The active
 * tree is rendered immediately from the router; inactive trees are the exact
 * React nodes the router handed us on their last COMMITTED render, so going
 * back restores scroll position, local state and already-fetched data in the
 * same frame — no refetch, no blank panel, no skeleton.
 *
 * The cache is written in a layout effect, never during render: an abandoned
 * concurrent render (StrictMode/concurrent React) must not replace the last
 * committed tree. The identity guard keeps repeated commits of the same tree
 * from re-rendering the cache in a loop.
 */
export function RoutePresence({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const [cache, setCache] = useState<Map<string, ReactNode>>(() => new Map());

	useLayoutEffect(() => {
		setCache((previous) => {
			if (previous.has(pathname) && previous.get(pathname) === children) return previous;
			const next = new Map(previous);
			next.set(pathname, children);
			return next;
		});
	}, [pathname, children]);

	const paths = [...new Set([...cache.keys(), pathname])];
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
						{active ? children : cache.get(path)}
					</div>
				);
			})}
		</>
	);
}
