/**
 * 01-T124 — the flagship Workspace route. The library and all its state are
 * client-owned (the shell fetches `/api/study/library` through `useLibrary`),
 * so this server page only mounts the study-space shell.
 */
import { StudySpace } from "@/components/study-space/study-space";

export const dynamic = "force-dynamic";

export default function WorkspacePage() {
	return <StudySpace />;
}
