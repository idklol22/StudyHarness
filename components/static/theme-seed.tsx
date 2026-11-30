"use client";

/** Restores the saved appearance on first paint (from the snapshot) and then
 * quietly re-reads /api/settings. This replaced the layout's server disk
 * read so the same shell can be prerendered into the static export. */
import { useEffect } from "react";
import { isBuiltinThemeId, type UserSettings } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { readSnapshot, writeSnapshot } from "@/src/lib/snapshot-cache";

export function ThemeSeed() {
	const { refreshThemes, onAppearanceChange } = useAppearance();
	useEffect(() => {
		let live = true;
		const saved = readSnapshot<UserSettings | null>("settings");
		if (saved?.appearance) onAppearanceChange(saved.appearance);
		void fetch("/api/settings", { cache: "no-store" })
			.then((response) => response.ok ? response.json() as Promise<{ settings?: UserSettings | null }> : Promise.resolve({ settings: null } as { settings?: UserSettings | null }))
			.then((body) => {
				const settings = body.settings ?? null;
				writeSnapshot("settings", settings);
				if (!live) return;
				const appearance = settings?.appearance;
				if (appearance?.theme && !isBuiltinThemeId(appearance.theme)) void refreshThemes();
				onAppearanceChange(appearance);
			})
			.catch(() => { /* keep the snapshot theme */ });
		return () => { live = false; };
	}, [onAppearanceChange, refreshThemes]);
	return null;
}
