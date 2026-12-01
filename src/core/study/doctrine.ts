/**
 * What the chat agent is told when a chat lives in a subject or topic (Study overhaul, Phase D).
 * Pure: builds the instruction block from the placement, the layered context and the material list.
 * It is added AFTER the built-in teacher/prober/practice prompt, never replacing it.
 */
import { focusAllows, focusInstruction } from "./chat-filter.ts";
import { batchNotesInstruction } from "./batch.ts";
import { roleLabel, tagsOf } from "./material-role.ts";
import { topicsForFocus } from "./topic-provenance.ts";
import { contextScopes, materialsIn, materialsUnder, materialTopicName, relatedContexts, selectedTopicIds, subjectOf, topicOf, type ChatPlacement, type Library } from "./model.ts";

/** Tool names this module adds (reserved so plugins cannot shadow them). */
export const STUDY_TOOL_NAMES = ["study_context", "study_material", "show_figure", "study_cards", "study_notes", "study_practice_next", "study_practice_rate", "save_chat_notes", "open_file", "page_snapshot", "make_diagram", "make_flashcards", "make_questions"] as const;

/** Caps of the variable study block (token diet, 2026-11-20). */
export const STUDY_BLOCK_CHARS = 6000;
export const RELATED_CHARS = 1500;
export const MATERIALS_MAX = 40;
const MATERIALS_CHARS = 2400;
const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`);

/** Canonical citation wording, shared verbatim by the study block and the agent prompt (stable for prompt caching). */
export const STUDY_CITATION_FORMAT =
	'Cite library facts inline as "(exact file name, p. N)" with the 1-based PDF page, e.g. "(Lecture 3.pdf, p. 12)". ' +
	'For a range use "(Lecture 3.pdf, pp. 12-14)". Use the file name from the Materials list; never invent a name or page. ' +
	'Also recognised: <file> page N, file.pdf p.N, bare file.ext and [file.ext].';
/** Short hint appended as the final line of study_context / study_material tool results. */
export const STUDY_TOOL_CITE_HINT =
	'Cite any fact from this output as (exact file name, p. N) using the PDF page shown here.';

const LAYERS = `Where to look, in this order — stop at the first layer that answers:
1. The topic context and subject context shown above (already in front of you; never re-fetch them).
2. study_context with a query: searches the material memory (contents, page-range summaries, stored page text).
3. study_material to read specific pages you have not read: it returns what is on them and remembers it.
Never read the same pages twice and never read a whole long document front to back: jump through the contents, read a few pages around the target, move on.`;

const SCRATCH = `This learner chose to START FROM SCRATCH. Do not probe and do not quiz them to find their level: assume a blank slate unless they say otherwise. Teach lesson-first:
- There is no probe assessment in the transcript; that is expected. Plan from the materials and the learner's stated goal.
- Use the materials' contents and summaries to scope a short plan (plan_init), then take the parts one at a time.
- For each part: explain it plainly, point at the figure or slide that shows it, give one small worked example, then ask one light check question before moving on.
- Keep steps short; follow where they are lost or curious. Their answers update what you assume; do not announce a level.`;

const CHECK = `This learner chose to CHECK WHAT THEY KNOW FIRST: run the normal probe, then teach from what it shows. Use the materials to choose what to probe.`;

const FILES_ONLY = `HANDING OVER FILES IS NOT A QUESTION. Files attached in a chat are saved to the subject/topic automatically. When the learner's message is mostly files, or says things like "these are today's notes / the slides / my class material", they are just giving you material:
- Do NOT start teaching, probing, quizzing, or planning a lesson, and do NOT ask what to do with them, what order to teach in, or what their level is.
- Reply briefly: say what you received and that it is saved to the subject/topic, then give a compact overview of what is in it (3–5 bullets: the main topics or lectures, anything notable).
- Close with ONE short line of optional next steps (for example: teach it, make class notes, make flashcards — or nothing, it is simply kept), then stop and wait. They can also just keep adding files or ask anything.
Only teach or ask questions when the learner asks you to, or sends a question or goal of their own along with the files.`;

const PRACTICE =`This is a PRACTICE chat. Draw practice from the topic's materials and the learner's flashcards (study_practice_next, then study_practice_rate with their honest 1–4 rating: 1 again, 2 hard, 3 good, 4 easy). Use cards for recall and the usual problems for application.`;

const NOTES = `Notes: keep the learner's class notes as you teach with study_notes — after each part is taught, add a few short blocks (a heading, 2–4 bullets, a sticky for a warning, the worked steps you just did, and a figure block for the slide or diagram you used). Annotate sparingly: give a figure a focus (pen marks) only for what this learner struggled with or got wrong; ordinary figures are clean screenshots. Call study_notes outline first if unsure what is already there; edit, never repeat. Short, like a student's own notes.`;

const CARDS = `Flashcards: when the learner gets something right for the first time, or a definition/fact is worth keeping, add a card with study_cards (one idea per card, question and answer short). Do not add cards the learner did not need. Write any maths in cards and notes in LaTeX ($...$ inline, $$...$$ displayed), never as plain text.`;

/**
 * A topic chat sees its own files first, then the subject-wide ones, then the other topics' (a topic can draw
 * on what its neighbours hold). A subject chat sees every file in the subject, topics' included.
 */
export function visibleMaterials(library: Library, placement: ChatPlacement) {
	if (!subjectOf(library, placement.subjectId)) return [];
	const chosen = selectedTopicIds(library, placement);
	if (!chosen.length) return materialsUnder(library, { subjectId: placement.subjectId });
	// Every selected topic's own files come first, then subject-wide files, then the remaining topics' files.
	const own = chosen.flatMap((topicId) => materialsIn(library, { subjectId: placement.subjectId, topicId }));
	const wide = materialsIn(library, { subjectId: placement.subjectId });
	const seen = new Set([...own, ...wide].map((m) => m.id));
	return [...own, ...wide, ...materialsUnder(library, { subjectId: placement.subjectId }).filter((m) => !seen.has(m.id))];
}

export interface DoctrineInput {
	library: Library;
	placement: ChatPlacement;
	kind: "teach" | "practice";
	/** "plain" keeps only the subject/topic context + materials list. The teaching
	 *  blocks (layers, start mode, files, notes, cards, practice) stay out. */
	mode?: "teach" | "plain";
	/** Cheap per-material read state, e.g. "read 12 of 80 pages". */
	readState?: (materialId: string) => string;
}

export function studyInstructions({ library, placement, kind, mode = "teach", readState }: DoctrineInput): string {
	const subject = subjectOf(library, placement.subjectId);
	if (!subject) return "";
	const topicNames = selectedTopicIds(library, placement).map((id) => topicOf(library, id)!.name);
	const where = topicNames.length === 1 ? `, topic "${topicNames[0]}"` : topicNames.length ? `, topics ${topicNames.map((name) => `"${name}"`).join(", ")}` : " (subject-wide)";
	const header = `# Study context\nThis chat belongs to the subject "${subject.name}"${where}.`;
	const out: string[] = [header];
	// T184: the manually entered instructor name is part of the agent's context so it can refer to them.
	if (subject.instructor?.trim()) out.push(`Instructor: ${subject.instructor.trim()}`);
	// Token diet (2026-11-20): the variable part of the block (contexts + related + materials) is capped at
	// STUDY_BLOCK_CHARS so a long-lived subject cannot swell every turn.
	const focus = placement.focus;
	const materials = visibleMaterials(library, placement).filter((m) => focusAllows(focus, tagsOf(m)));
	const matLine = (m: (typeof materials)[number]) => `- ${m.fileName} — ${m.pageCount} ${m.kind === "text" ? "text pages" : "pages"}${materialTopicName(library, m) ? `, in topic "${materialTopicName(library, m)}"` : ""}${readState ? `, ${readState(m.id)}` : ""}${m.role === "reference" ? ` [${roleLabel(tagsOf(m))}]` : ""} [id ${m.id}]`;
	let matText: string;
	if (materials.length) {
		const kept: string[] = [];
		let used = 0;
		for (const m of materials.slice(0, MATERIALS_MAX)) {
			const line = matLine(m);
			if (used + line.length > MATERIALS_CHARS && kept.length) break;
			kept.push(line); used += line.length + 1;
		}
		const more = materials.length - kept.length;
		matText = "## Materials\n" + kept.join("\n") + (more > 0 ? `\n+${more} more (find them with study_context)` : "");
	} else matText = `## Materials\nNone uploaded yet. ${mode === "plain" ? "Answer" : "Teach"} from what you know and what the learner says; they can add slides or notes any time.`;
	const layers = contextScopes(library, placement);
	// The citation-format paragraph is part of the variable block; subtract it so the cap still holds.
	let room = Math.max(0, STUDY_BLOCK_CHARS - header.length - matText.length - STUDY_CITATION_FORMAT.length);
	const layerShare = layers.length ? Math.floor((room * 0.65) / layers.length) : 0;
	for (const layer of layers) {
		const title = `## ${layer.level === "topic" ? "Topic" : "Subject"} context — ${layer.name}`;
		const body = layer.context.trim() ? clip(layer.context.trim(), layerShare) : "(Nothing recorded yet.)";
		out.push(`${title}\n${body}`);
		room -= title.length + body.length;
	}
	const allowedTopics = new Set(topicsForFocus(library, placement.subjectId, focus?.mode === "syllabus").map((t) => t.id));
	const related = relatedContexts(library, placement).filter((r) => allowedTopics.has(r.id));
	if (related.length) {
		const parts: string[] = [];
		for (const r of related) {
			const part = `### ${r.name}\n${clip(r.context, RELATED_CHARS)}`;
			if (room - part.length < 0 && parts.length) break;
			parts.push(part); room -= part.length;
		}
		const more = related.length - parts.length;
		out.push(`## ${topicNames.length ? "Related topics in this subject (background only; the chat's selected topics come first)" : "What each topic holds"}\n` + parts.join("\n\n") + (more > 0 ? `\n\n+${more} more topics (study_context can search them)` : ""));
	}
	out.push(matText);
	out.push(STUDY_CITATION_FORMAT);
	// Plain study chats are ordinary Claude-style conversations: the library
	// listing above is useful context, but none of the teaching/assessment
	// doctrine applies (startMode is ignored for these chats).
	out.push(...[focusInstruction(placement.focus), batchNotesInstruction(library, placement.focus) ?? ""].filter(Boolean));
	if (mode === "plain") return out.join("\n\n");
	out.push(LAYERS);
	out.push(kind === "practice" ? PRACTICE : placement.startMode === "scratch" ? SCRATCH : CHECK);
	if (kind !== "practice") out.push(FILES_ONLY);
	if (kind !== "practice") out.push(NOTES);
	out.push(CARDS);
	return out.join("\n\n");
}
