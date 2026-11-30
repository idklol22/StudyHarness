import { Suspense } from "react";
import { TilesScreen } from "@/components/static/screens";

/** Tiled board: ids come from the query string and each chat is fetched
 * through GET /api/chats/<id> in the client, never read from the server. */
export default function TilesPage() {
	return <Suspense fallback={null}><TilesScreen /></Suspense>;
}
