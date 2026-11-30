import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, Kalam } from "next/font/google";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { TauriBridgeBootstrap } from "@/components/tauri-bridge";
import { DesktopInteractive } from "@/components/desktop-interactive";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import { MotionPolicyProvider } from "@/components/ui/motion-policy";
import { ToastProvider } from "@/components/ui/toast";
import { RoutePresence } from "@/components/ui/route-transition";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { SearchPalette } from "@/components/search-palette";
import { ThemeScene } from "@/components/theme-scene";
import { PerfPreload } from "@/components/perf-preload";
import { effectiveTune } from "@/src/core";
import { readLayoutTheme } from "@/src/lib/layout-theme-static";
import { isStaticExport } from "@/src/lib/static-mode";
import { staticThemeBootScript } from "@/src/lib/theme-boot-script";
import { ThemeSeed } from "@/components/static/theme-seed";

// IBM Plex Sans for the whole interface, prose and titles; Plex Mono only for code (owner 2026-11-19).
const ui = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-plex" });
const prose = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });
// Handwriting for the Study notes pages (components/study/notes-view.tsx).
const hand = Kalam({ subsets: ["latin"], weight: ["300", "400", "700"], variable: "--font-hand" });

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

/**
 * 01-T169: the normal build keeps its disk-read first paint (through the
 * guarded helper outside app/). The static export prerenders factory values,
 * but a blocking inline script in <head> applies the saved snapshot theme
 * before the first frame; ThemeSeed then only refreshes quietly from /api.
 * No server-only import lives in this file.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
	const { appearance, theme, vars, glassAttr } = await readLayoutTheme();
	const tune = effectiveTune(theme, appearance?.glassEffects);
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable} ${hand.variable}`}
			style={vars as React.CSSProperties}
			data-theme={theme.id}
			data-scene={tune.scene}
			data-glass={glassAttr}
			data-theme-glass={tune.glass ? "1" : "0"}
			suppressHydrationWarning
		>
			{isStaticExport && (
				<head>
					{/* Static only: a blocking inline script paints the saved theme
					    before the body parses. No build-machine data is embedded
					    (only public theme ids and the snapshot keys). */}
					<script id="lh-static-theme-boot" dangerouslySetInnerHTML={{ __html: staticThemeBootScript() }} />
				</head>
			)}
			<body className="min-h-dvh antialiased">
			{/* Installs window.lh in Tauri before hydration; a no-op in browsers. */}
			<TauriBridgeBootstrap />
			{/* T165: tells the Electron shell when React has actually hydrated. */}
			<DesktopInteractive />
			{/* Owner rule: warm the code-split heavy chunks at idle so no route
			    ever shows a loading state; one import per idle callback. */}
			<PerfPreload />
			{/* T167: mirror the reduced-motion gate onto <html> and give every
			    optimistic rollback one global place to surface its toast. */}
			<MotionPolicyProvider>
				<ToastProvider>
					{/* The notification channel rides OUTSIDE everything: sidebar, dock,
					    and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
					<ServerEventsProvider>
						<PluginsProvider>
							<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
								<ThemeSeed />
								<ThemeScene />
								<SidebarProvider>
									<ActivityProvider>
										<AppShell><RoutePresence>{children}</RoutePresence></AppShell>
										{/* 01-T83: the one global search-and-ask palette, mounted once
										    for the whole shell (Ctrl/Cmd+K and the Today search box). */}
										<SearchPalette />
									</ActivityProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</PluginsProvider>
					</ServerEventsProvider>
				</ToastProvider>
			</MotionPolicyProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
