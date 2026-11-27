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

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
	CalendarIcon,
	FileCheck2Icon,
	LayoutPanelLeftIcon,
	MessageSquareIcon,
	SettingsIcon,
	SmartphoneIcon,
	WaypointsIcon,
} from "lucide-react";
import { useSidebar } from "@/components/sidebar";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { LhMark } from "@/components/lh-mark";
import { Hint } from "@/components/ui/hint";
import {
	PHONE_CACHE_KEY,
	PHONE_EVENT,
	PHONE_LAST_SEEN_KEY,
} from "@/components/phone/keys";
import { countUnread } from "@/src/core";
import { cn } from "@/lib/utils";

const RAIL_CLASS = "relative z-30 w-16 shrink-0 h-dvh border-r border-border bg-background";
const ITEM_CLASS = "lh-no-drag flex h-[50px] w-[52px] flex-col items-center justify-center gap-0.5 rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
const ACTIVE_CLASS = "bg-accent text-foreground shadow-[inset_2px_0_0_var(--primary)]";
const ICON_CLASS = "size-[18px]";
const LABEL_CLASS = "text-[11px] leading-none";
const BADGE_CLASS = "absolute -right-1 -top-1 z-10 flex min-w-4 h-4 items-center justify-center rounded-full bg-destructive px-1 text-destructive-foreground text-[10px] tabular-nums";

export interface AppRailViewProps {
	pathname: string;
	drawerOpen: boolean;
	onToggleDrawer: () => void;
	phoneUnread: number;
}

export function AppRailView({ pathname, drawerOpen, onToggleDrawer, phoneUnread = 0 }: AppRailViewProps) {
	const { open: openSettings } = useSettingsDialog();
	const onToday = pathname === "/";
	const onSubjects = pathname === "/subjects" || pathname.startsWith("/subjects/");
	const onWorkspace = pathname === "/workspace" || pathname.startsWith("/workspace/");
	const onPhone = pathname === "/phone";
	const item = (active: boolean) => cn(ITEM_CLASS, active && ACTIVE_CLASS);
	const current = (active: boolean) => (active ? "page" : undefined);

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
						className="lh-no-drag flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
					>
						<LhMark className="size-6" />
					</Link>
				</Hint>

				<Link href="/" aria-label="Today" aria-current={current(onToday)} className={item(onToday)}>
					<CalendarIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Today</span>
				</Link>

				<Link href="/subjects" aria-label="Subjects" aria-current={current(onSubjects)} className={item(onSubjects)}>
					<WaypointsIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Subjects</span>
				</Link>

				{/* 01-T124 — the Workspace door. Always mounted like every other
				    rail item; Today/Subjects gain no new buttons of their own. */}
				<Link href="/workspace" aria-label="Workspace" aria-current={current(onWorkspace)} className={item(onWorkspace)}>
					<LayoutPanelLeftIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Workspace</span>
				</Link>

				{/* T99 — the phone lives between Subjects and the Exams door.
				    The badge sits outside the label flow so 0 hides it and N
				    never shifts the icon; the whole control stays an lh-no-drag
				    island for Electron. */}
				<Link
					href="/phone"
					aria-label={`Phone, ${phoneUnread} unread`}
					aria-current={current(onPhone)}
					className={cn(item(onPhone), "relative")}
				>
					<SmartphoneIcon className={ICON_CLASS} aria-hidden="true" />
					<span className={LABEL_CLASS}>Phone</span>
					{phoneUnread > 0 && (
						<span aria-hidden="true" className={BADGE_CLASS}>{phoneUnread > 99 ? "99+" : phoneUnread}</span>
					)}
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
 * It also owns the Phone unread badge: the phone screen publishes each poll as
 * a `phone-messages-changed` window event, and while the learner is elsewhere
 * the rail re-reads T98's cache every 30 s so the badge stays honest.
 */
export function AppRail() {
	const pathname = usePathname();
	const { open, toggle } = useSidebar();
	const [phoneUnread, setPhoneUnread] = useState(0);

	useEffect(() => {
		const readCache = () => {
			try {
				const raw = window.localStorage.getItem(PHONE_CACHE_KEY);
				const cache: unknown = raw ? JSON.parse(raw) : [];
				setPhoneUnread(countUnread(Array.isArray(cache) ? cache : [], window.localStorage.getItem(PHONE_LAST_SEEN_KEY)));
			} catch {
				setPhoneUnread(0);
			}
		};
			const onChanged = (event: Event) => {
			const messages = (event as CustomEvent<{ messages?: unknown }>).detail?.messages;
			if (Array.isArray(messages)) {
				setPhoneUnread(countUnread(messages, window.localStorage.getItem(PHONE_LAST_SEEN_KEY)));
			} else {
				readCache();
			}
		};
		readCache();
		window.addEventListener(PHONE_EVENT, onChanged);
		return () => {
			window.removeEventListener(PHONE_EVENT, onChanged);
		};
	}, []);

	useEffect(() => {
		// While the thread is open the phone screen keeps the badge current
		// through the event; elsewhere we poll storage so a background tab
		// (or another window) cannot leave a stale number behind.
		if (pathname === "/phone") return;
		const timer = window.setInterval(() => {
			try {
				const raw = window.localStorage.getItem(PHONE_CACHE_KEY);
				const cache: unknown = raw ? JSON.parse(raw) : [];
				setPhoneUnread(countUnread(Array.isArray(cache) ? cache : [], window.localStorage.getItem(PHONE_LAST_SEEN_KEY)));
			} catch {
				setPhoneUnread(0);
			}
		}, 30_000);
		return () => window.clearInterval(timer);
	}, [pathname]);

	return <AppRailView pathname={pathname} drawerOpen={open} onToggleDrawer={toggle} phoneUnread={phoneUnread} />;
}
