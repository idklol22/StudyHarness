/** Server-only half of the layout theme boot. Loaded dynamically, and only
 * when LH_STATIC_EXPORT is not set, so the static export never evaluates it. */
import { connection } from "next/server";
import { readThemeBoot, type ThemeBoot } from "../server/theme-boot.ts";

export async function readServerTheme(): Promise<ThemeBoot> {
	// The record and theme files are per-machine disk state. connection()
	// keeps a prerendered normal-build route from baking the build machine's
	// record; the static export never reaches this function.
	await connection();
	return readThemeBoot();
}
