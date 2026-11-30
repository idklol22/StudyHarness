/**
 * 01-T124 — the flagship Workspace route. The library and all its state are
 * client-owned (the shell fetches `/api/study/library` through `useLibrary`),
 * so this page only mounts the study-space shell. Prerendered in the static
 * export; no server data read, no dynamic flag.
 */
import { StudySpace } from "@/components/study-space/study-space";

export default function WorkspacePage() {
	return <StudySpace />;
}
