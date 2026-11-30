import { redirect } from "next/navigation";
import { TodayScreen } from "@/components/today/today-screen";
import { readSettingsRecord } from "@/src/server";
import { getTodaySnapshot } from "@/src/server/today";
import { localDateISO } from "@/src/core/today/date";
import { resolveSettings, slotsConfigured, todayViewForParam } from "@/src/core";

// Dynamic: the configured state is server-rendered into the page (the
// setup CTA's truth on the first frame), and every navigation re-reads
// the record (dynamic routes aren't cached client-side).
export const dynamic = "force-dynamic";

export default async function HomePage({
	searchParams,
}: {
	searchParams: Promise<{ view?: string | string[] }>;
}) {
	// The old graph home moved to /subjects. Only the exact `view=map` escape
	// hatch redirects there; decide before reading settings so no setup state
	// is computed for a request that never renders Today.
	const { view } = await searchParams;
	if (todayViewForParam(view) === "map") redirect("/subjects");

	// First-run gate (model-slots wave): chats cannot start until the user
	// has picked all three slots — the dock shows the CTA while the raw
	// record's models section lacks any slot pin.
	const record = readSettingsRecord();
	// GRAPH RENDERING (owner, 2026-10-06): off = the home's main view is
	// the chains view. Resolved through the one core resolver (missing
	// section / absent key → factory default on); re-read per navigation.
	const rendering = resolveSettings(record ?? null).graph.rendering;
	const configured = slotsConfigured(record?.models);
	// OWNER RULE (no loading, anywhere): inline a LOCAL-ONLY snapshot at server
	// render so the first painted frame is the real Today screen. getToday()
	// would await a hub pull and write cache files here — that belongs to the
	// client's quiet refresh, never to first paint.
	const date = localDateISO();
	let initialData = null;
	try { initialData = getTodaySnapshot(date); } catch { /* degraded offline boot: the client effect recovers */ }
	return <TodayScreen initialConfigured={configured} rendering={rendering} initialDate={date} initialData={initialData} />;
}
