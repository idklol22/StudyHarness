/**
 * 02-T131 — pure rules for the study tools' generated items. No IO, no React,
 * no agent imports: naming, save-path/scope resolution and argument validation
 * are shared by the tool layer (src/agent/tools/study.ts) and its tests.
 *
 * A generated item is a text material written into a subject/topic scope. The
 * model authors its content as tool arguments (no extra model call); only
 * make_diagram uses the visual sub-agent, and that call lives in the server
 * port. Nothing here logs, reads files, or touches the library.
 */
import type { TileRef } from "../study-space/kinds.ts";
import type { Material, StudyScope } from "./model.ts";

/** The three kinds of authored item a study chat can save as a material. */
export type GeneratedKind = "diagram" | "flashcards" | "questions";

const PREFIX: Record<GeneratedKind, string> = {
	diagram: "Diagram - ",
	flashcards: "Flashcards - ",
	questions: "Questions - ",
};
const EXTENSION: Record<GeneratedKind, string> = {
	diagram: ".svg",
	flashcards: ".md",
	questions: ".md",
};

/**
 * The whole file name is capped at 116 characters (the same ceiling the plain
 * chat's note export uses). `now` only supplies a deterministic fallback slug
 * when the topic is blank after cleaning — a named topic yields a name derived
 * solely from that topic, so the same topic+now always yields the same name.
 */
export function generatedFileName(kind: GeneratedKind, topic: string, now: number): string {
	const prefix = PREFIX[kind];
	const extension = EXTENSION[kind];
	const room = 116 - prefix.length - extension.length;
	// cleanName (model.ts:124) collapses whitespace and trims; path separators
	// are removed so a topic can never escape the subject folder when it is
	// used as a file name.
	const cleaned = (typeof topic === "string" ? topic : "")
		.replace(/[\\/]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	const slug = (cleaned || (Number.isFinite(now) ? now : 0).toString(36)).slice(0, Math.max(1, room));
	return `${prefix}${slug}${extension}`;
}

/**
 * The fields of a tile a saved item (or an opened file) maps to. The unique
 * tile `id` is minted by the component with `makeTileId`, never here — this
 * module is pure. Pass an explicit `id` to get a complete `TileRef`; omit it
 * to get the record-facing fields (what `details.tile` carries).
 */
export type TileRefFields = Omit<TileRef, "id">;

export interface GeneratedSaved {
	/** The material id (becomes `fileId` on the tile). */
	id: string;
	subjectId: string;
	fileName: string;
	/** The tile kind: generated items are "generated"; opened files are "pdf". */
	kind: "generated" | "pdf";
}

export function generatedTileRef(saved: GeneratedSaved): TileRefFields;
export function generatedTileRef(saved: GeneratedSaved, id: string): TileRef;
export function generatedTileRef(saved: GeneratedSaved, id?: string): TileRefFields | TileRef {
	const fields: TileRefFields = {
		kind: saved.kind,
		subjectId: saved.subjectId,
		fileId: saved.id,
		title: saved.fileName,
	};
	return id === undefined ? fields : { id, ...fields };
}

/** The common result of every pure check in this module. */
export type Check<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Check<T> => ({ ok: true, value });
const bad = <T>(error: string): Check<T> => ({ ok: false, error });

export interface ScopeArgs {
	scope: StudyScope;
}

/**
 * Resolve an authored scope against what the chat can see. The subject must be
 * the one the visible materials belong to; a topic id must be one of the
 * visible topics (a topic of another subject can never be reached), otherwise
 * the caller gets a clear, retryable error. An empty shelf has no topic to
 * check but still accepts a subject-wide scope.
 */
export function resolveScope(args: ScopeArgs, visible: readonly Material[]): Check<StudyScope> {
	const scope = args?.scope;
	const subjectId = scope?.subjectId;
	if (typeof subjectId !== "string" || !subjectId.trim()) return bad("Give a subjectId for the saved item.");
	const subject = subjectId.trim();
	const topicId = scope.topicId;
	if (topicId !== undefined && (typeof topicId !== "string" || !topicId.trim())) return bad("topicId must be a non-empty string when given.");
	if (visible.length) {
		if (!visible.some((m) => m.scope.subjectId === subject)) return bad("That subject is not this chat's subject.");
		if (topicId !== undefined && !visible.some((m) => m.scope.subjectId === subject && m.scope.topicId === topicId.trim())) {
			return bad("That topic is not visible in this chat — it belongs to another subject or has no files here.");
		}
	}
	const cleanTopic = typeof topicId === "string" ? topicId.trim() : undefined;
	return ok(cleanTopic ? { subjectId: subject, topicId: cleanTopic } : { subjectId: subject });
}

/** A visible file, resolved by id or file name, within the chat's subject. */
function findMaterial(args: { fileId?: unknown }, visible: readonly Material[]): Check<Material> {
	if (!visible.length) return bad("No files in this subject yet.");
	const fileId = args.fileId;
	if (typeof fileId !== "string" || !fileId.trim()) return bad("Give a fileId (the file's id or name).");
	const found = visible.find((m) => m.id === fileId || m.fileName === fileId);
	if (!found) return bad(`Unknown file "${fileId}". Use one of: ${visible.map((m) => `${m.fileName} (id ${m.id})`).join("; ")}.`);
	return ok(found);
}

export interface OpenFileArgs {
	fileId: string;
	page?: number;
}
export interface OpenFileValue {
	material: Material;
	page?: number;
}

/** Validate `open_file`: a known file and an optional in-range page. */
export function validateOpenFile(args: OpenFileArgs, visible: readonly Material[]): Check<OpenFileValue> {
	const found = findMaterial(args, visible);
	if (!found.ok) return found;
	const page = args?.page;
	if (page !== undefined) {
		if (!Number.isInteger(page) || page < 1 || page > found.value.pageCount) {
			return bad(`${found.value.fileName} has ${found.value.pageCount} page${found.value.pageCount === 1 ? "" : "s"}; give a whole page in 1–${found.value.pageCount}.`);
		}
		return ok({ material: found.value, page });
	}
	return ok({ material: found.value });
}

export interface PageSnapshotArgs {
	fileId: string;
	page: number;
	rect?: { x: number; y: number; w: number; h: number };
}
export interface PageSnapshotValue {
	material: Material;
	page: number;
	rect?: { x: number; y: number; w: number; h: number };
}

/** Validate `page_snapshot`: a known PDF page and an optional 0–1 region. */
export function validatePageSnapshot(args: PageSnapshotArgs, visible: readonly Material[]): Check<PageSnapshotValue> {
	const found = findMaterial(args, visible);
	if (!found.ok) return found;
	if (found.value.kind === "text") return bad("Text files have no pages to snapshot.");
	const page = args?.page;
	if (!Number.isInteger(page) || page < 1 || page > found.value.pageCount) {
		return bad(`${found.value.fileName} has ${found.value.pageCount} page${found.value.pageCount === 1 ? "" : "s"}; give a whole page in 1–${found.value.pageCount}.`);
	}
	const rect = args?.rect;
	if (rect !== undefined) {
		if (!rect || typeof rect !== "object" || Array.isArray(rect)) return bad("rect must be an object with x, y, w and h.");
		for (const key of ["x", "y", "w", "h"] as const) {
			const value = rect[key];
			if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return bad(`rect.${key} must be a number between 0 and 1.`);
		}
		if (!(rect.w > 0 && rect.h > 0)) return bad("rect.w and rect.h must be greater than zero.");
		return ok({ material: found.value, page, rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } });
	}
	return ok({ material: found.value, page });
}

export const MAX_CARDS_PER_CALL = 24;
export const MAX_QUESTIONS_PER_CALL = 12;

export interface GeneratedCard {
	q: string;
	a: string;
	page?: number;
}
export interface CardsArgs extends ScopeArgs {
	cards: GeneratedCard[];
}

/** Validate `make_flashcards`: a subject/topic scope and 1–24 short cards. */
export function validateCards(args: CardsArgs): Check<{ scope: StudyScope; cards: GeneratedCard[] }> {
	const scope = resolveScope(args, []);
	if (!scope.ok) return scope;
	const cards = args?.cards;
	if (!Array.isArray(cards) || !cards.length) return bad("Give at least one card.");
	if (cards.length > MAX_CARDS_PER_CALL) return bad(`At most ${MAX_CARDS_PER_CALL} cards per call.`);
	const value: GeneratedCard[] = [];
	for (const [index, card] of cards.entries()) {
		if (!card || typeof card !== "object" || Array.isArray(card)) return bad(`Card ${index + 1} must be an object.`);
		const q = typeof card.q === "string" ? card.q.replace(/\s+/g, " ").trim() : "";
		const a = typeof card.a === "string" ? card.a.replace(/\s+/g, " ").trim() : "";
		if (!q || !a) return bad(`Card ${index + 1} needs a non-empty question (q) and answer (a).`);
		if (card.page !== undefined && (!Number.isInteger(card.page) || card.page < 1)) return bad(`Card ${index + 1} page must be a 1-based whole number.`);
		value.push({ q, a, ...(card.page !== undefined ? { page: card.page } : {}) });
	}
	return ok({ scope: scope.value, cards: value });
}

export interface GeneratedQuestion {
	q: string;
	options: string[];
	answer: string;
}
export interface QuestionsArgs extends ScopeArgs {
	questions: GeneratedQuestion[];
}

/** Validate `make_questions`: a scope and 1–12 MCQs whose answer is an option. */
export function validateQuestions(args: QuestionsArgs): Check<{ scope: StudyScope; questions: GeneratedQuestion[] }> {
	const scope = resolveScope(args, []);
	if (!scope.ok) return scope;
	const questions = args?.questions;
	if (!Array.isArray(questions) || !questions.length) return bad("Give at least one question.");
	if (questions.length > MAX_QUESTIONS_PER_CALL) return bad(`At most ${MAX_QUESTIONS_PER_CALL} questions per call.`);
	const value: GeneratedQuestion[] = [];
	for (const [index, question] of questions.entries()) {
		if (!question || typeof question !== "object" || Array.isArray(question)) return bad(`Question ${index + 1} must be an object.`);
		const q = typeof question.q === "string" ? question.q.replace(/\s+/g, " ").trim() : "";
		if (!q) return bad(`Question ${index + 1} needs a non-empty question (q).`);
		if (!Array.isArray(question.options) || question.options.length < 2) return bad(`Question ${index + 1} needs at least two options.`);
		const options: string[] = [];
		for (const option of question.options) {
			if (typeof option !== "string" || !option.trim()) return bad(`Question ${index + 1} has an empty option.`);
			options.push(option.trim());
		}
		const answer = typeof question.answer === "string" ? question.answer.trim() : "";
		if (!answer || !options.includes(answer)) return bad(`Question ${index + 1}'s answer must be exactly one of its options.`);
		value.push({ q, options, answer });
	}
	return ok({ scope: scope.value, questions: value });
}
