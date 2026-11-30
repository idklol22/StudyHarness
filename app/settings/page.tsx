import { SettingsScreen } from "@/components/static/screens";

/** Settings is dialog-only. The redirect is client-side so the URL stays
 * routable in the static export (server redirects are not exportable). */
export default function SettingsPage() {
	return <SettingsScreen />;
}
