import { Suspense } from "react";
import { NewSessionScreen } from "@/components/static/screens";

/** Static segment beats the sibling [id] route — "new" is never a chat id. */
export default function NewSessionPage() {
	return <Suspense fallback={null}><NewSessionScreen /></Suspense>;
}
