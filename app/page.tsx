import { HomeScreen } from "@/components/static/screens";

/** 01-T169: prerendered shell; all data reads (settings, Today, theme) are
 * client-side against /api/... with a synchronous snapshot seed. No Suspense
 * fallback: with useSearchParams gone, the whole Today screen is in the HTML. */
export default function HomePage() {
	return <HomeScreen />;
}
