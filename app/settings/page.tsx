import { redirect } from "next/navigation";

/**
 * The settings surface graduated into a centered dialog over the app
 * (settings-app wave, 2026-09-20 — owner decision: modal-only, no page).
 * The URL stays routed but redirects: nothing should land on a dead
 * page. T76 adds `?settings=1` to the redirect, which the provider consumes
 * once after mount to open this same modal; old bookmarks still work, and
 * mod+, and the rail's Settings item open it directly.
 */
export default function SettingsPage() {
	redirect("/chat/new?settings=1");
}
