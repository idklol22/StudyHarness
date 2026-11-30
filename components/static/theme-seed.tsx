"use client";

/**
 * Keeps the appearance provider in step with the pre-paint theme script and
 * then quietly refreshes /api/settings.
 *
 * The blocking script in app/layout.tsx paints the saved snapshot theme before
 * the first frame; this component syncs React state to the same snapshot so
 * the provider's layout effects cannot repaint the factory palette after
 * hydration. It also caches the exact CSS variables (including imported
 * custom themes) for the NEXT launch's inline script.
 */
import { useEffect, useState } from "react";
import { effectiveTune, glassPanelAttr, isBuiltinThemeId, type UserSettings } from "@/src/core";
import { appearanceVars, useAppearance } from "@/components/settings/appearance";
import { readSnapshot, writeSnapshot, flushSnapshot } from "@/src/lib/snapshot-cache";
import { mergeSettingsResponse } from "@/src/lib/settings-snapshot";
import { THEME_BOOT_SNAPSHOT_KEY, type ThemeBootPayload } from "@/src/lib/theme-boot-script";

export function ThemeSeed() {
	const { refreshThemes, onAppearanceChange, appearance, activeTheme, resolvedMode } = useAppearance();
	const [synced, setSynced] = useState(false);

	useEffect(() => {
		let live = true;
		const saved = readSnapshot<UserSettings | null>("settings");
		if (saved?.appearance) {
			if (saved.appearance.theme && !isBuiltinThemeId(saved.appearance.theme)) void refreshThemes();
			onAppearanceChange(saved.appearance);
		}
		setSynced(true);
		void fetch("/api/settings", { cache: "no-store" })
			.then((response) => response.ok ? response.json() as Promise<{ settings?: UserSettings | null }> : Promise.resolve({ settings: null } as { settings?: UserSettings | null }))
			.then((body) => {
				const result = mergeSettingsResponse(body.settings ?? null, readSnapshot<UserSettings | null>("settings"));
				// A null response on first boot / file-access error is "no
				// update": never reset the theme to factory or drop the seed.
				if (!result.update) return;
				writeSnapshot("settings", result.value);
				if (!live) return;
				const next = result.value?.appearance;
				if (next?.theme && !isBuiltinThemeId(next.theme)) void refreshThemes();
				onAppearanceChange(next);
			})
			.catch(() => { /* keep the snapshot theme */ });
		return () => { live = false; };
	}, [onAppearanceChange, refreshThemes]);

	// Precompute the palette the head script will apply on the next launch.
	useEffect(() => {
		if (!synced) return;
		const tune = effectiveTune(activeTheme, appearance.glassEffects);
		const payload: ThemeBootPayload = {
			mode: resolvedMode,
			themeId: activeTheme.id,
			scene: tune.scene,
			glass: glassPanelAttr(appearance),
			themeGlass: tune.glass ? "1" : "0",
			vars: appearanceVars(appearance, activeTheme),
		};
		writeSnapshot(THEME_BOOT_SNAPSHOT_KEY, payload);
		flushSnapshot(THEME_BOOT_SNAPSHOT_KEY);
	}, [synced, appearance, activeTheme, resolvedMode]);

	return null;
}
