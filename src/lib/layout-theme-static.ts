/**
 * 01-T169 — build-time-safe theme boot for the root layout.
 *
 * The normal build/dev reads the machine's settings record (see
 * layout-theme-server.ts). The static export must not: it would bake the
 * build machine's theme into every prerendered page. Under LH_STATIC_EXPORT
 * this helper returns the factory theme and never loads the server module.
 * Keeping this indirection outside app/ also means no page/layout file
 * imports a server-only module.
 */
import { effectiveColors, effectiveTune, glassPanelAttr, resolveTheme, themeVars } from "../core";
import type { ThemeBoot } from "../server/theme-boot.ts";

const FACTORY_THEME = resolveTheme(undefined);

export const STATIC_THEME_BOOT: ThemeBoot = {
	appearance: undefined,
	theme: FACTORY_THEME,
	vars: themeVars(effectiveColors(FACTORY_THEME, undefined), FACTORY_THEME.mode, effectiveTune(FACTORY_THEME, undefined)),
	glassAttr: glassPanelAttr(undefined),
};

export async function readLayoutTheme(): Promise<ThemeBoot> {
	if (process.env.LH_STATIC_EXPORT === "1") return STATIC_THEME_BOOT;
	const { readServerTheme } = await import("./layout-theme-server.ts");
	return readServerTheme();
}
