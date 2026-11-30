import { Suspense } from "react";
import { HomeScreen } from "@/components/static/screens";

/** 01-T169: prerendered shell; all data reads (settings, Today, theme) are
 * client-side against /api/... with a synchronous snapshot seed. */
export default function HomePage() {
	return <Suspense fallback={null}><HomeScreen /></Suspense>;
}
