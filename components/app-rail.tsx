"use client";

/**
 * T76 — the 64px app rail. This is the primary navigation on EVERY route;
 * the wide sessions column is now a drawer that the Chats item reveals.
 *
 * `AppRailView` is deliberately pure: it takes the pathname and the drawer
 * state as props so its markup can be static-rendered without a Next router
 * or a SidebarProvider. `AppRail` is the connected shell, supplying those
 * three values from the hooks that own them.
 *
 * Chrome notes (Electron): the strip at the top of the rail is first in DOM
 * because Electron resolves drag regions by DOM order. Its height is the
 * macOS traffic-light band (a physical constant divided by the live zoom —
 * the same rule the old sidebar header used), so rail controls begin below
 * the native lights. Every control is an explicit `lh-no-drag` island. The
 * sidebar keeps its own `lh-drag` header but no longer carries the lights
 * gutter; Windows/Linux WCO gutters are untouched.
 */

import type { MouseEvent } from "react";
import { useCallback, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
	CalendarIcon,
	FileCheck2Icon,
	LayoutPanelLeftIcon,
	MessageSquareIcon,
	SettingsIcon,
	WaypointsIcon,
} from "lucide-react";
import { useSidebar } from "@/components/sidebar";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { LhMark } from "@/components/lh-mark";
import { Hint } from "@/components/ui/hint";
import { isPlainLeftClick, useRouteTransition } from "@/components/ui/route-transition";
import { cn } from "@/lib/utils";

const RAIL_CLASS = "relative z-30 w-16 shrink-0 h-dvh border-r border-border bg-background";
/* T167: hover tints land instantly (no colour transition); only the press
   scale/fade is token-timed, and :active snaps on the very next frame. */
const ITEM_CLASS = "lh-no-drag lh-pressable flex h-[50px] w-[52px] flex-col items-center justify-center gap-0.5 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
const ACTIVE_CLASS = "bg-accent text-foreground shadow-[inset_2px_0_0_var(--primary)]";
const ICON_CLASS = "size-[18px]";
const LABEL_CLASS = "text-[11px] leading-none";

/** The main doors are dynamic server routes: Next skips automatic prefetch
 *  for them, so the connected rail warms them on intent and on idle. */
export const MAIN_ROUTES = ["/", "/subjects", "/workspace"] as const;

export interface AppRailViewProps {
	pathname: string;
	drawerOpen: boolean;
	onToggleDrawer: () => void;
	/** Injected by the connected shell; the pure view stays router-free. */
	onPrefetch?: (href: string) => void;
	/** Optimistic destination, set on click before the new route commits. */
	pendingPath?: string | null;
	/** Returns true when the navigation was taken over (view transition). */
	onNavigate?: (href: string) => boolean;
}

export function AppRailView({ pathname, drawerOpen, onToggleDrawer, onPrefetch, pendingPath, onNavigate }: AppRailViewProps) {
	const prefetch = (href: string) => onPrefetch?.(href);
	const { open: openSettings } = useSettingsDialog();
	// The highlight follows the click, not the server: within one frame the
	// rail already shows where the learner is going while the skeleton paints.
	const activePath = pendingPath ?? pathname;
	const onToday = activePath === "/";
	const onSubjects = activePath === "/subjects" || activePath.startsWith("/subjects/");
	const onWorkspace = activePath === "/workspace" || activePath.startsWith("/workspace/");
	const item = (active: boolean) => cn(ITEM_CLASS, active && ACTIVE_CLASS);
	const current = (active: boolean) => (active ? "page" : undefined);
	const follow = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
		if (event.defaultPrevented || !isPlainLeftClick(event)) return;
		if (onNavigate?.(href)) event.preventDefault();
	};

	return (
		<nav aria-label="App" className={RAIL_CLASS} style={{ display: "flex", flexDirection: "column" }}>
			{/* The macOS traffic-light clearance lives HERE now, not in the
			    sidebar's header. In the plain browser both vars fall back to
			    zero/one and the strip has no height; on Windows/Linux there
			    are no lights, so their WCO gutters stay exactly as they were. */}
			<div
				aria-hidden="true"
				className="lh-drag shrink-0"
				style={{ height: "calc(var(--lh-traffic-lights-height, 0px) / var(--lh-zoom, 1))" }}
			/>
			<div className="flex flex-1 flex-col items-center gap-1 py-2.5">
				{/* The owner's mark stays the home link, now a quiet 36px chip.
				    Review 02-T77: ⌘G now opens /subjects, so this tooltip no
				    longer advertises that chord — it reads plainly "Home". */}
				<Hint label="Home" side="right">
					<Link
						href="/"
						aria-label="Home"
						onMouseEnter={() => prefetch("/")}
						onFocus={() => prefetch("/")}
						onClick={follow("/")}
						className="lh-no-drag lh-pressable flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
					>
						<LhMark className="size-6" />
					</Link>
				</Hint>

				<Link href="/" aria-label="Today" aria-current={current(onToday)} onMouseEnter={() => prefetch("/")} onFocus={() => prefetch("/")} onClick={follow("/")} className={item(onToday)}>
					<CalendarIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Today</span>
				</Link>

				<Link href="/subjects" aria-label="Subjects" aria-current={current(onSubjects)} onMouseEnter={() => prefetch("/subjects")} onFocus={() => prefetch("/subjects")} onClick={follow("/subjects")} className={item(onSubjects)}>
					<WaypointsIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Subjects</span>
				</Link>

				{/* 01-T124 — the Workspace door. Always mounted like every other
				    rail item; Today/Subjects gain no new buttons of their own. */}
				<Link href="/workspace" aria-label="Workspace" aria-current={current(onWorkspace)} onMouseEnter={() => prefetch("/workspace")} onFocus={() => prefetch("/workspace")} onClick={follow("/workspace")} className={item(onWorkspace)}>
					<LayoutPanelLeftIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Workspace</span>
				</Link>

				{/* A reserved door, not a disabled button: no href, no handler,
				    no focus, and never an active item. */}
				<span
					aria-disabled="true"
					tabIndex={-1}
					title="Exams come later"
					className={cn(ITEM_CLASS, "opacity-35 cursor-default")}
				>
					<FileCheck2Icon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Exams</span>
				</span>

				<div className="flex-1" aria-hidden="true" />

				{/* Chats is the drawer's handle. Its active state IS the drawer
				    being open — the sessions themselves stay inside the drawer. */}
				<Hint label="Chats" action="toggle-sidebar" side="right">
					<button
						type="button"
						aria-label="Chats"
						aria-expanded={drawerOpen}
						aria-current={current(drawerOpen)}
						onClick={onToggleDrawer}
						className={item(drawerOpen)}
					>
						<MessageSquareIcon className={ICON_CLASS} aria-hidden="true" />
						<span className={LABEL_CLASS}>Chats</span>
					</button>
				</Hint>

				<button
					type="button"
					aria-label="Settings"
					className={item(false)}
					onClick={() => openSettings()}
				>
					<SettingsIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Settings</span>
				</button>
			</div>
		</nav>
	);
}

/**
 * The connected rail — the only T76 code that reads navigation/chrome state.
 * It supplies the pure view with the pathname and the drawer state.
 */
export function AppRail() {
	const pathname = usePathname();
	const router = useRouter();
	const { open, toggle } = useSidebar();
	// The pathname lives in a ref so the callback (and therefore the idle
	// warm effect) keeps ONE identity: changing the route must not re-prefetch
	// all three surfaces, only the initial idle pass does that.
	const pathnameRef = useRef(pathname);
	pathnameRef.current = pathname;
	const prefetch = useCallback((href: string) => {
		if (href === pathnameRef.current) return;
		try { router.prefetch(href); } catch { /* prefetch is best effort */ }
	}, [router]);
	// Warm the three main routes once the shell is idle, so a click switches
	// without waiting for a dynamic-route server round trip.
	useEffect(() => {
		const w = window as Window & {
			requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
			cancelIdleCallback?: (handle: number) => void;
		};
		const warm = () => { for (const href of MAIN_ROUTES) prefetch(href); };
		if (typeof w.requestIdleCallback === "function") {
			const handle = w.requestIdleCallback(warm, { timeout: 1500 });
			return () => w.cancelIdleCallback?.(handle);
		}
		const timer = window.setTimeout(warm, 1200);
		return () => window.clearTimeout(timer);
	}, [prefetch]);
	const { pending, navigate } = useRouteTransition();
	return (
		<AppRailView
			pathname={pathname}
			pendingPath={pending}
			onNavigate={navigate}
			onPrefetch={prefetch}
			drawerOpen={open}
			onToggleDrawer={toggle}
		/>
	);
}

