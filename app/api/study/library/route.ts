/**
 * GET  /api/study/library  — subjects, topics and material references.
 * POST /api/study/library  — one action per request (operation-based, so unrelated edits are never overwritten):
 *   {action:"create-subject", name}            → {subject}   (an existing name returns it: create-on-the-spot is idempotent)
 *   {action:"create-topic", subjectId, name, parentId?: string|null} → {topic, library}   (subtopic, max 3 levels)
 *   {action:"move-topic", id, parentId: string|null} → {library}   (null = top level; cycle/depth/name guarded)
 *   {action:"promote-idea", subjectId, topicId, ideaId} → {topic, library}   (idea becomes a subtopic; old id redirects)
 *   {action:"rename-subject", id, name} · {action:"rename-topic", id, name}
 *   {action:"delete-subject", id} · {action:"delete-topic", id, mode?: "promote"|"cascade"}
 *                                  (promote is the default: children and files move up; cascade takes the
 *                                   whole branch; unreferenced stored PDFs are removed in both)
 *   {action:"remove-material", id} · {action:"move-material", id, subjectId, topicId?}
 *   {action:"set-meta", id, meta:{lecture?, date?, kind?, title?}}  (edit a file's lecture details)
 *   {action:"accept-suggestion", id, renames?: {index: name}} · {action:"dismiss-suggestion", id}   (suggested topics for a file)
 *   {action:"accept-all-suggestions", subjectId?} → {topics: string[]}   (sequential accepts; later ones see the updated library)
 *   {action:"dismiss-all-suggestions", subjectId?} → {count}             (quiet bulk dismiss)
 *   {action:"assign-material", id, topicId? | newTopicName?}   (move the file into a topic the learner picks; ideas are then found for it)
 *   {action:"link-material", id, topicId? | newTopicName?}     (also put the file in another topic, keeping it where it is)
 *   {action:"add-idea"|"edit-idea"|"remove-idea", subjectId, topicId?, id?, name?, summary?}
 *   {action:"set-color", id, color: number | null}  (a subject's colour as a hue; null = automatic)
 *   {action:"add-deadline", subjectId, topicId?, title, due, kind?} · {action:"edit-deadline", id, title?, due?, kind?}
 *   {action:"remove-deadline", id} · {action:"toggle-deadline", id}   (Overview deadlines)
 *   {action:"understand-material", id}          (re-run the background understanding of a file: text, skim, topics/ideas)
 */
import { StudyInputError, classifySubject, flushPendingSubjectDeletes, queueSubjectDelete, readOrganizationAction, resolveEngine, seedAcceptedTopics, digestMaterial, study } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ library: study.library() });
}

const text = (v: unknown, label: string): string => {
	if (typeof v !== "string") throw new StudyInputError(`${label} is required.`);
	return v;
};

/** A topic's parent id: omitted (create) is left to the caller, null is top level, a string names a topic. */
const parentIdOf = (v: unknown): string | null | undefined => {
	if (v === undefined) return undefined;
	if (v === null) return null;
	if (typeof v === "string") return v;
	throw new StudyInputError("parentId must be a topic id or null.");
};

/** The learner's edits to a suggestion: {index: "new name" | {name?, topicId?, parentTopicId?, ideas?: [{name, summary?, pages?}]}}. */
function readEdits(source: unknown): Record<number, string | { name?: string; topicId?: string; parentTopicId?: string; ideas?: Array<{ name: string; summary?: string; pages?: string }> }> | undefined {
	if (!source || typeof source !== "object") return undefined;
	const str = (v: unknown) => (typeof v === "string" ? v : undefined);
	type Edit = string | { name?: string; topicId?: string; parentTopicId?: string; ideas?: Array<{ name: string; summary?: string; pages?: string }> };
	return Object.fromEntries(Object.entries(source as Record<string, unknown>).flatMap(([k, v]): Array<[number, Edit]> => {
		if (typeof v === "string") return v.trim() ? [[Number(k), v]] : [];
		if (!v || typeof v !== "object") return [];
		const e = v as Record<string, unknown>;
		const ideas = Array.isArray(e.ideas)
			? e.ideas.flatMap((i) => { const r = (i ?? {}) as Record<string, unknown>; const name = str(r.name)?.trim(); return name ? [{ name, ...(str(r.summary) ? { summary: str(r.summary) } : {}), ...(str(r.pages) ? { pages: str(r.pages) } : {}) }] : []; })
			: undefined;
		return [[Number(k), { ...(str(e.name)?.trim() ? { name: str(e.name) } : {}), ...(str(e.topicId) ? { topicId: str(e.topicId) } : {}), ...(str(e.parentTopicId) ? { parentTopicId: str(e.parentTopicId) } : {}), ...(ideas ? { ideas } : {}) }]];
	}));
}

export async function POST(request: Request) {
	let raw: Record<string, unknown>;
	try { raw = (await readOrganizationAction(request)) as Record<string, unknown>; }
	catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Bad request." }, { status: 400 }); }
	try {
		switch (raw.action) {
			case "create-subject": {
				const before = new Set(study.library().subjects.map((s) => s.id));
				const subject = study.createSubject(raw.name);
				// A new subject is filed under its broad field (places related subjects near each other in the 3D graph).
				if (!before.has(subject.id)) classifySubject(subject.id, { engineFor: resolveEngine });
				return Response.json({ subject, library: study.library() });
			}
			case "create-topic": {
				const topic = study.createTopic(text(raw.subjectId, "subjectId"), raw.name, parentIdOf(raw.parentId));
				return Response.json({ topic, library: study.library() });
			}
			case "move-topic": {
				const parentId = parentIdOf(raw.parentId);
				if (parentId === undefined) throw new StudyInputError("parentId is required (null for top level).");
				study.moveTopic(text(raw.id, "id"), parentId);
				break;
			}
			case "promote-idea": {
				const topic = study.promoteIdeaToSubtopic(
					{ subjectId: text(raw.subjectId, "subjectId"), topicId: text(raw.topicId, "topicId") },
					text(raw.ideaId, "ideaId"),
				);
				return Response.json({ topic, library: study.library() });
			}
			case "rename-subject": study.renameSubject(text(raw.id, "id"), raw.name); break;
			case "set-instructor": study.setInstructor(text(raw.id, "id"), raw.instructor === null ? null : text(raw.instructor, "instructor")); break;
			case "set-hidden-in-map": study.setHiddenInMap(text(raw.id, "id"), raw.hiddenInMap === true); break;
			case "rename-topic": study.renameTopic(text(raw.id, "id"), raw.name); break;
			case "delete-subject": {
				const id = text(raw.id, "id");
				study.deleteSubject(id);
				// The linked Planner tasks live in the hub, not here: queue the cleanup so
				// an offline hub retries on the next cloud-agent pass. The local
				// subject delete has already succeeded at this point.
				queueSubjectDelete(id);
				void flushPendingSubjectDeletes().catch((error) => console.error("[study] subject-delete flush failed:", error));
				break;
			}
			case "delete-topic": {
				const mode = raw.mode ?? "promote";
				if (mode !== "promote" && mode !== "cascade") throw new StudyInputError("mode must be promote or cascade.");
				study.deleteTopic(text(raw.id, "id"), mode);
				break;
			}
			case "remove-material": study.removeMaterial(text(raw.id, "id")); break;
			case "set-tags": {
				if (!Array.isArray(raw.ids) || raw.ids.some((x: unknown) => typeof x !== "string")) throw new StudyInputError("ids must be a list of file ids.");
				study.setMaterialTags(raw.ids, raw.tags ?? {});
				break;
			}
			case "suggest-batch": {
				if (!Array.isArray(raw.proposals)) throw new StudyInputError("proposals must be a list.");
				study.suggestBatch(text(raw.batchId, "batchId"), raw.proposals);
				break;
			}
			case "set-meta": study.setMaterialMeta(text(raw.id, "id"), raw.meta); break;
			case "move-material":
				study.moveMaterial(text(raw.id, "id"), { subjectId: text(raw.subjectId, "subjectId"), ...(typeof raw.topicId === "string" ? { topicId: raw.topicId } : {}) });
				break;
			case "accept-suggestion": {
				// edits: {index: {name?, topicId?, ideas?: [{name, summary?, pages?}]}}; a plain string is a new name ("renames" is the older spelling).
				const accepted = study.acceptSuggestion(text(raw.id, "id"), readEdits(raw.edits ?? raw.renames));
				seedAcceptedTopics(accepted, { engineFor: resolveEngine });
				return Response.json({ topics: accepted.map((a) => a.topicId), library: study.library() });
			}
			case "dismiss-suggestion": study.dismissSuggestion(text(raw.id, "id")); break;
			case "accept-all-suggestions": {
				const { topics, accepted } = study.acceptAllSuggestions(typeof raw.subjectId === "string" && raw.subjectId ? raw.subjectId : undefined);
				// Bulk acceptance must seed context exactly like a single accept.
				if (accepted.length) seedAcceptedTopics(accepted, { engineFor: resolveEngine });
				return Response.json({ topics, library: study.library() });
			}
			case "dismiss-all-suggestions": {
				const count = study.dismissAllSuggestions(typeof raw.subjectId === "string" && raw.subjectId ? raw.subjectId : undefined);
				return Response.json({ count, library: study.library() });
			}
			case "set-color": study.setColor(text(raw.id, "id"), raw.color === null ? null : Number(raw.color)); break;
			case "add-deadline": {
				const deadline = study.addDeadline({
					subjectId: text(raw.subjectId, "subjectId"),
					...(typeof raw.topicId === "string" && raw.topicId ? { topicId: raw.topicId } : {}),
					title: raw.title,
					due: raw.due,
					...(raw.kind !== undefined ? { kind: raw.kind } : {}),
				});
				return Response.json({ deadline, library: study.library() });
			}
			case "edit-deadline": study.editDeadline(text(raw.id, "id"), {
				...(raw.title !== undefined ? { title: raw.title } : {}),
				...(raw.due !== undefined ? { due: raw.due } : {}),
				...(raw.kind !== undefined ? { kind: raw.kind } : {}),
			}); break;
			case "remove-deadline": study.removeDeadline(text(raw.id, "id")); break;
			case "toggle-deadline": study.toggleDeadline(text(raw.id, "id")); break;
			case "assign-material": case "link-material": {
				const r = (raw.action === "link-material" ? study.linkMaterial : study.assignMaterial)(text(raw.id, "id"), { ...(typeof raw.topicId === "string" && raw.topicId ? { topicId: raw.topicId } : {}), ...(typeof raw.newTopicName === "string" ? { newTopicName: raw.newTopicName } : {}) });
				// Ideas the learner typed while choosing the topic are kept as theirs; the rest are found in the background.
				if (Array.isArray(raw.ideas)) for (const n of raw.ideas.slice(0, 20)) if (typeof n === "string" && n.trim()) study.addIdea({ subjectId: r.material.scope.subjectId, topicId: r.topicId }, { name: n });
				// The file's ideas for that topic are found in the background (activity panel).
				digestMaterial(r.material.id, { engineFor: resolveEngine });
				return Response.json({ topicId: r.topicId, library: study.library() });
			}
			case "add-idea": case "edit-idea": case "remove-idea": {
				const target = { subjectId: text(raw.subjectId, "subjectId"), ...(typeof raw.topicId === "string" && raw.topicId ? { topicId: raw.topicId } : {}) };
				if (raw.action === "add-idea") study.addIdea(target, { name: String(raw.name ?? ""), ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}) });
				else if (raw.action === "edit-idea") study.editIdea(target, text(raw.id, "id"), { ...(typeof raw.name === "string" ? { name: raw.name } : {}), ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}) });
				else study.removeIdea(target, text(raw.id, "id"));
				break;
			}
			case "understand-material": digestMaterial(study.material(text(raw.id, "id")).id, { engineFor: resolveEngine }); break;
			default: return Response.json({ error: "Unknown action." }, { status: 400 });
		}
		return Response.json({ library: study.library() });
	} catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 400 });
		console.error("[study] library action failed:", error);
		return Response.json({ error: "Could not change the library." }, { status: 500 });
	}
}
