/**
 * THEMES (theme wave, 2026-11-04): the color vocabulary the user picks,
 * imports and exports, and its translation into the shadcn tokens the
 * components already consume. Pure and browser-safe: the layout (first
 * paint), the provider, the Settings section and the themes API share it.
 *
 * A theme is 12 hex colors plus the variant it renders as (dark/light).
 * Built-in presets live here; custom ones are JSON files under
 * config.THEMES_DIR (the ThemeStore port). The settings record names the
 * active theme by id and carries per-color OVERRIDES that survive every
 * theme switch (owner ruling: losing user config is worse than an odd
 * combination).
 */

import type { AppearanceSettings } from "./settings.ts";
import { LETCODE_THEMES } from "./letcode-themes.ts";
import { blendHex, contrastRatio, rgba, subjectLightness } from "./theme-contrast.ts";

/** The variant on screen: the `dark`/`light` class on <html>. */
export type ThemeMode = "dark" | "light";
/** Kept for the mode-aware renderers (graph canvas, mermaid). */
export type RenderedMode = ThemeMode;

/** The 12 theme colors, in the order the Settings grid shows them. */
export const THEME_COLOR_KEYS = [
	"background",
	"accent",
	"surface",
	"bold",
	"border",
	"italic",
	"text",
	"code",
	"textMuted",
	"error",
	"success",
	"warning",
] as const;

/** One of the twelve theme colors. */
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
/** A full palette: every key, each a #hex. */
export type ThemeColors = Record<ThemeColorKey, string>;

/** The keys whose override lives in `appearance.colors` — the other three
 *  keep their pre-theme homes (`background`, `mdRendering.boldColor` and
 *  `mdRendering.italicColor`). */
export const COLOR_OVERRIDE_KEYS = [
	"surface",
	"border",
	"text",
	"textMuted",
	"accent",
	"code",
	"error",
	"success",
	"warning",
] as const;

/** A key whose override lives in `appearance.colors`. */
export type ColorOverrideKey = (typeof COLOR_OVERRIDE_KEYS)[number];
/** `appearance.colors`: hex wins over the theme; null/absent = the theme's color. */
export type AppearanceColorOverrides = Partial<Record<ColorOverrideKey, string | null>>;

/** The file / JSON shape (import and export). */
export interface ThemeFile {
	name: string;
	mode: ThemeMode;
	colors: ThemeColors;
}

/** A theme in the catalog: a preset (`builtin`) or an imported file,
 *  addressed by its slug id. */
export interface Theme extends ThemeFile {
	id: string;
	builtin: boolean;
	/** Per-theme tuning of the semantic tokens beyond the 12 colors. Absent
	 *  (imported themes) = derived from the 12 colors by deriveTune. */
	tune?: ThemeTune;
}

/** The background scene a theme draws on the fixed canvas behind the app. */
export type ThemeScene = "none" | "dust" | "smoke" | "clouds" | "swirl" | "grove" | "cyber" | "drive" | "life" | "room";

/** The semantic role tokens that are not one of the 12 colors (brief:
 *  --surface-2, --surface-raised, --border-strong, --text-faint,
 *  --accent-contrast, --focus, --selection, --scrim, --shadow). Hand-tuned
 *  per built-in theme; tests/theme-contrast.test.ts pins their readability. */
export interface ThemeTune {
	surface2: string;
	raised: string;
	borderStrong: string;
	textFaint: string;
	/** Text/icon ink drawn ON the accent color. */
	accentContrast: string;
	focus: string;
	/** Focus ring width in px (2 for the Contrast theme). */
	focusWidth: number;
	/** CSS color of the text selection. */
	selection: string;
	/** Alpha of the veil (the background color) laid over the scene. */
	scrimAlpha: number;
	/** CSS box-shadow for raised surfaces and popovers. */
	shadow: string;
	scene: ThemeScene;
	/** Glass tiles: translucent blurred surfaces (never reading surfaces). */
	glass: boolean;
	/** Brightest pixel the theme's scene can draw (scrim contrast test). */
	scenePeak: string;
}

/** The theme a record without `appearance.theme` renders. */
export const DEFAULT_THEME_ID = "default";

/** #rgb / #rrggbb (case-insensitive). Mirrors settings.isHexColor without
 *  importing it (settings.ts imports this module's types). */
function isHex(value: unknown): value is string {
	return typeof value === "string" && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value);
}

/** Validate an imported theme: `{ ok: false, error }` names the first bad
 *  field so the import card can say what is wrong. Unknown keys drop. */
export function parseThemeFile(raw: unknown): { ok: true; theme: ThemeFile } | { ok: false, error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "theme must be a JSON object" };
	const r = raw as Record<string, unknown>;
	if (typeof r.name !== "string" || !r.name.trim()) return { ok: false, error: "name must be a non-empty string" };
	if (!themeIdFromName(r.name)) return { ok: false, error: "name must contain a letter or digit" };
	if (r.mode !== "dark" && r.mode !== "light") return { ok: false, error: 'mode must be "dark" or "light"' };
	if (!r.colors || typeof r.colors !== "object" || Array.isArray(r.colors)) {
		return { ok: false, error: "colors must be an object" };
	}
	const c = r.colors as Record<string, unknown>;
	const colors = {} as ThemeColors;
	for (const key of THEME_COLOR_KEYS) {
		if (!isHex(c[key])) return { ok: false, error: `colors.${key} must be a #hex color` };
		colors[key] = c[key];
	}
	return { ok: true, theme: { name: r.name.trim(), mode: r.mode, colors } };
}

/** The sanitizer form: the theme, or null when anything is off. */
export function sanitizeThemeFile(raw: unknown): ThemeFile | null {
	const parsed = parseThemeFile(raw);
	return parsed.ok ? parsed.theme : null;
}

/** "Rosé Pine Moon" → "rose-pine-moon". Empty when nothing survives. */
export function themeIdFromName(name: string): string {
	return name
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, 64)
		.replace(/^-+|-+$/g, "");
}

/** Valid theme ids: the slug grammar themeIdFromName produces. */
export function isThemeId(value: unknown): value is string {
	return typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;
}

function builtin(name: string, mode: ThemeMode, c: ThemeColors, tune?: ThemeTune): Theme {
	return { id: themeIdFromName(name), name, mode, colors: c, builtin: true, ...(tune ? { tune } : {}) };
}

/** The presets, in grid order. Default = the app's original dark palette
 *  (app/globals.css carries it as literals; tests pin the two equal).
 *  Catppuccin: base/surface0/surface1, mauve accent, lavender/pink/peach
 *  emphasis; Latte takes mantle/surface0 instead, because surface0 on a
 *  light page reads as a heavy gray slab, and Frappé's bold is flamingo
 *  (owner, 2026-11-04).
 *  Rosé Pine: base/surface/highlight-med, iris accent, iris/rose/gold
 *  emphasis. Gruvbox Dark: medium (bg0/bg0_s/bg2) with the bright
 *  accents; orange accent, blue/purple/aqua emphasis. Ivory: warm ivory
 *  page, terracotta accent, blue/green/clay emphasis. Pastel: a gray-cream
 *  page with soft green, purple and orange inks. NvChad Onedark: base46's
 *  onedark. */
export const BUILTIN_THEMES: readonly Theme[] = [
	{
		// "Mono" (all-themes wave): the black/white default keeps its stored id.
		id: DEFAULT_THEME_ID,
		name: "Mono",
		mode: "dark",
		builtin: true,
		tune: {
			surface2: "#131313", raised: "#181818", borderStrong: "#6e6e6e", textFaint: "#767676", accentContrast: "#050505",
			focus: "#d4d4d4", focusWidth: 1.5, selection: "rgba(212, 212, 212, 0.28)", scrimAlpha: 0.8,
			shadow: "0 18px 50px rgba(0, 0, 0, 0.55)", scene: "none", glass: false, scenePeak: "#050505",
		},
		colors: {
			// Minimal black & white (owner 2026-11-19): near-black page, white and shades of white, little colour.
			background: "#050505", surface: "#0d0d0d", border: "#1f1f1f", text: "#f2f2f2", textMuted: "#8f8f8f",
			accent: "#d4d4d4", bold: "#f2f2f2", italic: "#f2f2f2", code: "#f2f2f2",
			error: "#e5484d", success: "#46a758", warning: "#e5a03b",
		},
	},
	...LETCODE_THEMES.map((t) => builtin(t.name, t.mode, t.colors, t.tune)),
	// The inverse of the minimal black/white Default (Round 5): kept as an option, never the default.
	builtin("Default Light", "light", {
		background: "#fafafa", surface: "#f0f0f0", border: "#dedede", text: "#111111", textMuted: "#6b6b6b",
		accent: "#333333", bold: "#111111", italic: "#111111", code: "#111111",
		error: "#c93038", success: "#2f7d43", warning: "#9a6a1f",
	}),
	builtin("Catppuccin Latte", "light", {
		background: "#eff1f5", surface: "#e6e9ef", border: "#ccd0da", text: "#4c4f69", textMuted: "#6c6f85",
		accent: "#8839ef", bold: "#7287fd", italic: "#ea76cb", code: "#fe640b",
		error: "#d20f39", success: "#40a02b", warning: "#df8e1d",
	}),
	builtin("Catppuccin Frappé", "dark", {
		background: "#303446", surface: "#414559", border: "#51576d", text: "#c6d0f5", textMuted: "#a5adce",
		accent: "#ca9ee6", bold: "#eebebe", italic: "#f4b8e4", code: "#ef9f76",
		error: "#e78284", success: "#a6d189", warning: "#e5c890",
	}),
	builtin("Catppuccin Macchiato", "dark", {
		background: "#24273a", surface: "#363a4f", border: "#494d64", text: "#cad3f5", textMuted: "#a5adcb",
		accent: "#c6a0f6", bold: "#b7bdf8", italic: "#f5bde6", code: "#f5a97f",
		error: "#ed8796", success: "#a6da95", warning: "#eed49f",
	}),
	builtin("Catppuccin Mocha", "dark", {
		background: "#1e1e2e", surface: "#313244", border: "#45475a", text: "#cdd6f4", textMuted: "#a6adc8",
		accent: "#cba6f7", bold: "#b4befe", italic: "#f5c2e7", code: "#fab387",
		error: "#f38ba8", success: "#a6e3a1", warning: "#f9e2af",
	}),
	builtin("Rosé Pine", "dark", {
		background: "#191724", surface: "#1f1d2e", border: "#403d52", text: "#e0def4", textMuted: "#908caa",
		accent: "#c4a7e7", bold: "#c4a7e7", italic: "#ebbcba", code: "#f6c177",
		error: "#eb6f92", success: "#9ccfd8", warning: "#f6c177",
	}),
	builtin("Rosé Pine Dawn", "light", {
		background: "#faf4ed", surface: "#fffaf3", border: "#dfdad9", text: "#575279", textMuted: "#797593",
		accent: "#907aa9", bold: "#907aa9", italic: "#d7827e", code: "#ea9d34",
		error: "#b4637a", success: "#56949f", warning: "#ea9d34",
	}),
	builtin("Gruvbox Dark", "dark", {
		background: "#282828", surface: "#32302f", border: "#504945", text: "#ebdbb2", textMuted: "#a89984",
		accent: "#fe8019", bold: "#83a598", italic: "#d3869b", code: "#8ec07c",
		error: "#fb4934", success: "#b8bb26", warning: "#fabd2f",
	}),
	builtin("Ivory", "light", {
		background: "#faf9f5", surface: "#f0eee6", border: "#e0ddd2", text: "#3d3d3a", textMuted: "#83827d",
		accent: "#d97757", bold: "#3266c9", italic: "#3f8f6b", code: "#c4613f",
		error: "#c43d3d", success: "#3f8f6b", warning: "#b8822a",
	}),
	builtin("Pastel", "light", {
		background: "#f2f0e8", surface: "#e8e6dc", border: "#d6d3c6", text: "#4a4842", textMuted: "#8f8b80",
		accent: "#4f8a46", bold: "#4f8a46", italic: "#8a5cb5", code: "#b8623b",
		error: "#c0533f", success: "#4f8a46", warning: "#b8862c",
	}),
	builtin("NvChad Onedark", "dark", {
		background: "#1e222a", surface: "#282c34", border: "#42464e", text: "#abb2bf", textMuted: "#565c64",
		accent: "#61afef", bold: "#c882e7", italic: "#a3b8ef", code: "#e7c787",
		error: "#e06c75", success: "#98c379", warning: "#e7c787",
	}),
];

/** The app's original dark palette, and the fallback for a missing id. */
export const DEFAULT_THEME: Theme = BUILTIN_THEMES[0]!;

/** Preset ids are reserved: imports never take them, DELETE refuses them. */
export function isBuiltinThemeId(id: string): boolean {
	return BUILTIN_THEMES.some((t) => t.id === id);
}

/** The active theme: the record's id among builtins and customs, or
 *  Default when the id is absent or its file is gone. */
export function resolveTheme(id: string | null | undefined, customs: readonly Theme[] = []): Theme {
	if (!id) return DEFAULT_THEME;
	return BUILTIN_THEMES.find((t) => t.id === id) ?? customs.find((t) => t.id === id) ?? DEFAULT_THEME;
}

/** The single place the two override homes merge onto the theme: the
 *  legacy keys (`background`, `mdRendering.boldColor/italicColor`) and
 *  `colors`. A null/absent override = the theme's color. */
export function effectiveColors(theme: ThemeFile, appearance: AppearanceSettings | undefined): ThemeColors {
	const out: ThemeColors = { ...theme.colors };
	if (!appearance) return out;
	if (isHex(appearance.background)) out.background = appearance.background;
	if (isHex(appearance.mdRendering?.boldColor)) out.bold = appearance.mdRendering.boldColor;
	if (isHex(appearance.mdRendering?.italicColor)) out.italic = appearance.mdRendering.italicColor;
	for (const key of COLOR_OVERRIDE_KEYS) {
		const v = appearance.colors?.[key];
		if (isHex(v)) out[key] = v;
	}
	return out;
}

/** Shift every channel by `add`, clamped to 0–255 (always #rrggbb out). */
export function shiftHex(hex: string, add: number): string {
	const n = hex.length === 4
		? hex.slice(1).split("").map((c) => parseInt(c + c, 16))
		: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
	return `#${n.map((c) => Math.min(255, Math.max(0, c + add)).toString(16).padStart(2, "0")).join("")}`;
}

/** The hover surface sits one step off `surface`: lighter on dark,
 *  darker on light (#1c1c1c → #2a2a2a, the original hand-picked hover). */
const HOVER_STEP = 14;

/** The tuning a theme without its own gets, derived from its 12 colors so
 *  imported themes still define every semantic token. */
export function deriveTune(c: ThemeColors, mode: ThemeMode): ThemeTune {
	const dark = mode === "dark";
	const step = dark ? 1 : -1;
	const onAccent = contrastRatio(c.background, c.accent) >= contrastRatio("#ffffff", c.accent) ? c.background : "#ffffff";
	return {
		surface2: shiftHex(c.surface, 8 * step),
		raised: shiftHex(c.surface, 16 * step),
		borderStrong: blendHex(c.text, c.border, 0.45),
		textFaint: blendHex(c.textMuted, c.background, 0.7),
		accentContrast: contrastRatio(onAccent, c.accent) >= contrastRatio("#000000", c.accent) ? onAccent : "#000000",
		focus: c.accent,
		focusWidth: 1.5,
		selection: rgba(c.accent, dark ? 0.3 : 0.22),
		scrimAlpha: 0.8,
		shadow: dark ? "0 18px 50px rgba(0, 0, 0, 0.55)" : "0 14px 40px rgba(0, 0, 0, 0.16), 0 1px 3px rgba(0, 0, 0, 0.1)",
		scene: "none",
		glass: false,
		scenePeak: c.background,
	};
}

/** The tuning in force: the theme's own, else derived. */
export function tuneOf(theme: { mode: ThemeMode; colors: ThemeColors; tune?: ThemeTune }): ThemeTune {
	return theme.tune ?? deriveTune(theme.colors, theme.mode);
}

/** The tuning actually applied: with "Glass & animated backgrounds" off (the default) every theme is solid
 *  (no glass tiles) and sceneless; the theme's own tune still says what it would do when switched on. */
export function effectiveTune(
	theme: { mode: ThemeMode; colors: ThemeColors; tune?: ThemeTune },
	effects: boolean | undefined,
): ThemeTune {
	const t = tuneOf(theme);
	return effects === true ? t : { ...t, scene: "none", glass: false };
}

/** THE adapter: 12 theme colors (+ the tuning) → the CSS variables set on
 *  <html>. `--accent` stays the shadcn HOVER surface (derived from
 *  `surface`, so hovers never turn the highlight color); the theme's
 *  accent is `--lh-accent` (ring, toggles, the selected theme card). The
 *  semantic role tokens of the theme brief ride along as `--lh-*`:
 *  surface-2, raised, border-strong, text-faint, accent-contrast, focus,
 *  selection, scrim, shadow (+ subject-l, the subject swatch lightness). */
export function themeVars(c: ThemeColors, mode: ThemeMode, tune?: ThemeTune): Record<string, string> {
	const t = tune ?? deriveTune(c, mode);
	return {
		"--background": c.background,
		"--foreground": c.text,
		"--card": c.surface,
		"--card-foreground": c.text,
		"--popover": c.surface,
		"--popover-foreground": c.text,
		"--primary": c.text,
		"--primary-foreground": c.background,
		"--secondary": c.surface,
		"--secondary-foreground": c.text,
		"--muted": c.surface,
		"--muted-foreground": c.textMuted,
		"--accent": shiftHex(c.surface, mode === "dark" ? HOVER_STEP : -HOVER_STEP),
		"--accent-foreground": c.text,
		"--destructive": c.error,
		"--border": c.border,
		"--input": c.border,
		"--ring": c.accent,
		"--lh-accent": c.accent,
		"--lh-line-strong": c.text,
		"--lh-ink-strong": c.bold,
		"--lh-ink-italic": c.italic,
		"--lh-ink-code": c.code,
		"--lh-error": c.error,
		"--lh-success": c.success,
		"--lh-warning": c.warning,
		"--lh-surface-2": t.surface2,
		"--lh-raised": t.raised,
		"--lh-border-strong": t.borderStrong,
		"--lh-text-faint": t.textFaint,
		"--lh-accent-contrast": t.accentContrast,
		"--lh-focus": t.focus,
		"--lh-focus-width": `${t.focusWidth}px`,
		"--lh-selection": t.selection,
		"--lh-scrim": rgba(c.background, t.scrimAlpha),
		"--lh-shadow": t.shadow,
		"--lh-subject-l": `${subjectLightness([c.surface, c.background, t.surface2], mode)}%`,
	};
}

/** Export: the active theme with every override applied — importing the
 *  file back reproduces exactly what is on screen. */
export function exportThemeFile(theme: ThemeFile, appearance: AppearanceSettings | undefined): ThemeFile {
	return { name: theme.name, mode: theme.mode, colors: effectiveColors(theme, appearance) };
}
