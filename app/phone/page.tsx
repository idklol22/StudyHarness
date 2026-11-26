/**
 * T99 — the Planner↔Harness phone conversation. Server-rendered first frame
 * listens the hub config so the "Synced"/"Offline" label is true on paint;
 * every message row, attachment and composer interaction lives behind the
 * client screen and T98's `/api/phone/*` contract.
 */
import { PhoneScreen } from "@/components/phone/phone-screen";
import { loadCloudAgentConfig } from "@/src/server";

export const dynamic = "force-dynamic";

export default function PhonePage() {
	return <PhoneScreen initialConfigured={!!loadCloudAgentConfig()} />;
}
