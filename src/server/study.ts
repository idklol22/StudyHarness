/**
 * The Study service (Study overhaul, owner 2026-11-19): the one place that changes the library.
 * Subjects/topics/materials rules live in core/study/model.ts; this adds storage (managed copies, memory,
 * page images) and PDF access. Every library change is a synchronous read-modify-write (no awaits between
 * read and write), so concurrent requests cannot lose updates.
 *
 * Material rules (owner: "remove redundant PDFs to save space"):
 *   - an upload is hashed; a file already stored is referenced, never copied again;
 *   - when the last reference to a file goes (material/topic/subject deleted) its PDF, page memory and page
 *     images are removed;
 *   - page images are a cache: those used in notes are pinned, the rest are pruned to a cap.
 */
import fs from "node:fs";
import path from "node:path";
import {
	addMaterial, createSubject, createTopic, setColor, setField, deleteSubject, deleteTopic, moveMaterial, removeMaterial, renameSubject,
	renameTopic, setContext, setMaterialMeta, setInstructor, setHiddenInMap, type Library, type Material, type MaterialDigest, type StudyScope, type Removal,
} from "../core/study/model.ts";
import { descendantTopicIds, validateMove, type DeleteMode } from "../core/study/topic-tree.ts";
import { type MediaExtension } from "../core/study/media.ts";
import { readMaterialMeta } from "../core/study/lecture-meta.ts";
import { replaceMaterialText } from "../core/study/note-file.ts";
import { noteFileName, parseNoteFile, sanitizeNoteName, serializeNoteFile, uniqueNoteFileName, type NoteFileMeta } from "../core/study-space/note-save.ts";
import { parseFrontmatter, stripFrontmatter } from "../core/study-space/frontmatter.ts";
import { searchNotes, type NoteDocument } from "../core/study-space/note-search.ts";
import type { NoteTemplate } from "../core/study-space/note-templates.ts";
import { dropIdeasOnlyFrom, topicsOnlyFrom } from "../core/study/material-cleanup.ts";
import { addDeadline, editDeadline, removeDeadline, toggleDeadline, type NewDeadline } from "../core/study/deadlines.ts";
import { lookup, recordBatch, recordPages, type MaterialMemory } from "../core/study/material-memory.ts";
import { isTextName, textOutline, textPages } from "../core/study/text-material.ts";
import { bulkApplyTags, tagsOf, type MaterialTags } from "../core/study/material-role.ts";
import { mergeBatchSuggestions } from "../core/study/batch.ts";
import { acceptSuggestion, acceptAllSuggestions, addIdea, addSuggestion, assignMaterial, linkMaterial, dismissSuggestion, dismissAllSuggestions, editIdea, ideasOf, mergeIdeas, removeIdea, setIdeas, tidyLibrary, type IncomingIdea, type SuggestionEdit } from "../core/study/ideas.ts";
import type { SuggestedTopic } from "../core/study/model.ts";
import { promoteIdea } from "../core/study/promotion.ts";
import type { TextRun } from "../core/study/text-boxes.ts";
import type { FigureRegion } from "../core/study/figures.ts";
import { guessField } from "../core/study/fields.ts";
import type { LinkEndpoint } from "../core/study/links.ts";
import {
	addLink as addLinkRule, dismissLinkPair, linkToForTopic, matchTopicsToLinks, pairKey, pruneLinks, reconcileAutoLinks,
	removeLink as removeLinkRule, setRelation as setRelationRule, suggestSameLinks, validateLink,
	type LinkRelation, type LinkSuggestion, type LinksFile, type StudyLink,
} from "../core/study/links.ts";
import { sha256Of, type PageImage, type StudyStore } from "../store/study.ts";

export const MAX_MATERIAL_BYTES = 150 * 1024 * 1024;
export const MAX_TEXT_BYTES = 5 * 1024 * 1024;

/** T129 — the only image types accepted from note pastes, mapped to their storage extension. */
export const NOTE_IMAGE_MIME: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
};
const NOTE_IMAGE_EXT: Record<string, string> = Object.fromEntries(
	Object.entries(NOTE_IMAGE_MIME).map(([mime, ext]) => [ext, mime]),
);

/** A note whose stored blob is missing still appears in search with empty text. */
function readSafeNoteText(store: StudyStore, material: Material): string {
	try { return store.readText(material.sha256); }
	catch { return ""; }
}
const PDF_MAGIC = Buffer.from("%PDF-");

export interface StudyPdf {
	pageCount(absolute: string): Promise<number>;
	texts(absolute: string, pages: readonly number[]): Promise<Array<{ page: number; text: string }>>;
	/** Text runs with their boxes (fractions of the page) — for placing annotations exactly. Optional. */
	textBoxes?(absolute: string, page: number): Promise<TextRun[]>;
	render(absolute: string, options: { pages: readonly number[]; dpi?: number; format?: "jpeg" | "png" }): Promise<Array<{ page: number; image: string; mimeType: "image/jpeg" | "image/png"; width: number; height: number; text: string }>>;
}

export class StudyInputError extends Error {}

export function createStudyService(store: StudyStore, pdf: StudyPdf, hooks: { onMaterialsChanged?: () => void } = {}) {
	/** Cheap identity of the subject/topic id→name map: changes only on create/rename/delete, not idea/deadline edits. */
	const namesOf = (lib: Library) => [
		...lib.subjects.map((s) => `${s.id}:${s.name}`),
		...lib.topics.map((t) => `${t.id}:${t.name}`),
	].join("|");
	function change<T>(fn: (lib: Library) => { library: Library; result: T; orphaned?: string[] }): T {
		const before = store.readLibrary();
		const { library, result, orphaned } = fn(before);
		store.writeLibrary(tidyLibrary(library));
		for (const hash of orphaned ?? []) store.deleteFile(hash);
		// T135: the global catalogue follows material changes and subject/topic rename/create/delete.
		// A name change needs no new summary (the hash cache is untouched), only an index rewrite.
		// Idea/deadline-only edits stay out of scope.
		if (before.materials !== library.materials || namesOf(before) !== namesOf(library)) hooks.onMaterialsChanged?.();
		return result;
	}
	const guard = <T>(fn: () => T): T => {
		try { return fn(); } catch (error) { throw error instanceof StudyInputError ? error : new StudyInputError(error instanceof Error ? error.message : String(error)); }
	};
	/** After a note is re-pointed at new bytes, reclaim the old blob when no other material still uses it. */
	const reclaimOldHash = (oldHash: string, newHash: string): void => {
		if (oldHash === newHash) return;
		if (!store.readLibrary().materials.some((m) => m.sha256 === oldHash)) store.deleteFile(oldHash);
	};
	/** Notebooks and cards belong to a scope; deleting the scope deletes them (the files they pinned go with the library). */
	const dropScopeDocs = (ids: string[]) => {
		for (const id of ids) {
			// Every notebook of the scope (its index lists them), then the index, the default notebook and the cards.
			for (const entry of store.readDoc<Array<{ id: string }>>("notes", `index_${id}`, [])) store.deleteDoc("notes", entry.id);
			store.deleteDoc("notes", `index_${id}`);
			for (const kind of ["notes", "cards"] as const) store.deleteDoc(kind, id);
		}
	};
	const withRemoval = (r: Removal) => ({ library: r.library, result: undefined, orphaned: r.orphaned });
	/**
	 * 02-T161: copy a topic's opaque notes/cards documents into a subtopic's scope. Unlike `rekeyScopeDocs`
	 * this keeps the source: the parent's notes/cards stay reachable, and copied cards get the child's name.
	 */
	const copyScopeDocs = (from: string, to: string, name: string) => {
		if (from === to) return;
		type IndexEntry = { id: string };
		const fromIndex = store.readDoc<IndexEntry[]>("notes", `index_${from}`, []);
		if (fromIndex.length) {
			const toIndex = store.readDoc<IndexEntry[]>("notes", `index_${to}`, []);
			const known = new Set(toIndex.map((e) => e.id));
			store.writeDoc("notes", `index_${to}`, [...toIndex, ...fromIndex.filter((e) => !known.has(e.id))]);
		}
		const legacy = store.readDoc<unknown>("notes", from, null);
		if (legacy !== null && store.readDoc<unknown>("notes", to, null) === null) store.writeDoc("notes", to, legacy);
		type Cards = { cards: Array<{ id: string; group?: string }> };
		const fromCards = store.readDoc<Cards | null>("cards", from, null);
		if (fromCards) {
			const toCards = store.readDoc<Cards | null>("cards", to, null);
			const ids = new Set((toCards?.cards ?? []).map((c) => c.id));
			store.writeDoc("cards", to, { ...(toCards ?? {}), cards: [...(toCards?.cards ?? []), ...fromCards.cards.map((c) => ({ ...c, group: name })).filter((c) => !ids.has(c.id))] });
		}
	};
	/**
	 * Promote mode rekeys a deleted topic's opaque notes/cards documents onto its parent scope (the subject
	 * when it had no parent). Notebooks keep their own ids; only the scope index moves. Merging by id means
	 * a parent that already has notes/cards loses nothing.
	 */
	const rekeyScopeDocs = (from: string, to: string) => {
		if (from === to) return;
		type IndexEntry = { id: string };
		const fromIndex = store.readDoc<IndexEntry[]>("notes", `index_${from}`, []);
		const toIndex = store.readDoc<IndexEntry[]>("notes", `index_${to}`, []);
		if (fromIndex.length) {
			const known = new Set(toIndex.map((e) => e.id));
			store.writeDoc("notes", `index_${to}`, [...toIndex, ...fromIndex.filter((e) => !known.has(e.id))]);
		}
		store.deleteDoc("notes", `index_${from}`);
		const legacy = store.readDoc<unknown>("notes", from, null);
		if (legacy !== null) {
			if (store.readDoc<unknown>("notes", to, null) === null) store.writeDoc("notes", to, legacy);
			store.deleteDoc("notes", from);
		}
		type Cards = { cards: Array<{ id: string }> };
		const fromCards = store.readDoc<Cards | null>("cards", from, null);
		if (fromCards) {
			const toCards = store.readDoc<Cards | null>("cards", to, null);
			const ids = new Set((toCards?.cards ?? []).map((c) => c.id));
			store.writeDoc("cards", to, { ...(toCards ?? {}), cards: [...(toCards?.cards ?? []), ...fromCards.cards.filter((c) => !ids.has(c.id))] });
			store.deleteDoc("cards", from);
		}
	};

	// Links live in their own file. A link whose endpoint is deleted is pruned on read
	// (and persisted, so stored JSON never keeps dangling ids) and on every delete action.
	const readLinks = (): LinksFile => {
		const file = store.readLinks();
		const pruned = pruneLinks(file, store.readLibrary());
		if (pruned.links.length !== file.links.length) store.writeLinks(pruned);
		return pruned;
	};
	const pruneStoredLinks = () => store.writeLinks(pruneLinks(store.readLinks(), store.readLibrary()));
	/** T183: keep automatic  links in sync with the library after every topic create/rename/accept. */
	const reconcileLinks = () => {
		const file = readLinks();
		const r = reconcileAutoLinks(store.readLibrary(), file);
		if (r.links !== file) store.writeLinks(r.links);
		return r;
	};

	/** A markdown / plain-text file: cut into virtual pages and remembered straight away (the text is the content, no model read). */
	async function addText(bytes: Buffer, input: { fileName: string; scope: StudyScope }): Promise<{ material: Material; created: boolean; alreadyStored: boolean }> {
		if (!isTextName(input.fileName)) throw new StudyInputError("Only PDF, Markdown (.md) and text (.txt) files can be added. Export slides (PowerPoint, Keynote) to PDF first.");
		if (bytes.length > MAX_TEXT_BYTES) throw new StudyInputError(`That text file is larger than ${MAX_TEXT_BYTES / 1024 / 1024} MB.`);
		if (bytes.includes(0)) throw new StudyInputError("That file is not text.");
		const hash = sha256Of(bytes);
		const wasStored = store.hasMaterial(hash);
		const stored = store.saveMaterial(hash, bytes, "txt");
		const pages = textPages(bytes.toString("utf8"));
		if (!store.readMemory(hash).read.length) {
			const outline = textOutline(pages);
			store.writeMemory(hash, recordBatch(store.readMemory(hash), { pages: pages.map((text, i) => ({ n: i + 1, text })), summary: outline.summary, concepts: outline.concepts, toc: outline.toc }));
		}
		try {
			return guard(() => change((lib) => {
				const r = addMaterial(lib, { sha256: hash, fileName: path.basename(input.fileName.replace(/\\/g, "/")), pageCount: pages.length, bytes: bytes.length, scope: input.scope, kind: "text" });
				return { library: r.library, result: { material: r.material, created: r.created, alreadyStored: wasStored || r.shared } };
			}));
		} catch (error) {
			if (stored && !store.readLibrary().materials.some((m) => m.sha256 === hash)) store.deleteFile(hash);
			throw error;
		}
	}

	/** Frontmatter of the user-visible `.md` copy, from the library + any existing file. */
	function noteMetaOf(material: Material, library: Library): NoteFileMeta {
		const prior = parseNoteFile(store.readNote(material.fileName)).meta;
		const subject = library.subjects.find((s) => s.id === material.scope.subjectId)?.name ?? "";
		return {
			subject: prior.subject ?? subject,
			title: prior.title ?? material.meta?.title ?? material.fileName.replace(/\.md$/i, ""),
			date: prior.date ?? material.meta?.date ?? material.addedAt.slice(0, 10),
		};
	}

	/** Mirror a saved note into the one user-visible notes folder. */
	function mirrorNoteFile(material: Material, library: Library, text: string): void {
		if (material.kind !== "text" || !/\.md$/i.test(material.fileName) || material.meta?.source !== "notes") return;
		store.writeNote(material.fileName, serializeNoteFile(noteMetaOf(material, library), text));
	}

	/** Replace the text of a note, keeping its scope, meta and media details. */
	async function editText(id: string, text: string): Promise<void> {
		// `guard` cannot normalise an async rejection: do it inside the body.
		try {
			if (typeof text !== "string") throw new StudyInputError("Text must be a string.");
			const bytes = Buffer.from(text, "utf8");
			if (bytes.length > MAX_TEXT_BYTES) throw new StudyInputError(`That text file is larger than ${MAX_TEXT_BYTES / 1024 / 1024} MB.`);
			if (bytes.includes(0)) throw new StudyInputError("That file is not text.");
			const hash = sha256Of(bytes);
			const pages = textPages(text);
			const previous = store.readLibrary().materials.find((x) => x.id === id);
			if (!previous) throw new StudyInputError("That file no longer exists.");
			// Notes are the only editable text. Filed media carries `phone` but has no
			// `kind: "text"` — editing one would replace its media hash with a text hash.
			if (previous.kind !== "text") throw new StudyInputError("Only notes can have their text edited.");
			const oldHash = previous.sha256;
			const stored = store.saveMaterial(hash, bytes, "txt");
			try {
				change((lib) => {
					const m = lib.materials.find((x) => x.id === id);
					if (!m) throw new StudyInputError("That file no longer exists.");
					if (m.kind !== "text") throw new StudyInputError("Only notes can have their text edited.");
					const library = { ...lib, materials: lib.materials.map((x) => x.id === id ? { ...x, sha256: hash, bytes: bytes.length, pageCount: pages.length } : x) };
					mirrorNoteFile(m, lib, text);
					return { library, result: undefined };
				});
			} catch (error) {
				if (stored && !store.readLibrary().materials.some((m) => m.sha256 === hash)) store.deleteFile(hash);
				throw error;
			}
			if (!store.readMemory(hash).read.length) {
				const outline = textOutline(pages);
				store.writeMemory(hash, recordBatch(store.readMemory(hash), { pages: pages.map((t, i) => ({ n: i + 1, text: t })), summary: outline.summary, concepts: outline.concepts, toc: outline.toc }));
			}
			// A rewrite leaves the old blob behind when no other material uses it.
			reclaimOldHash(oldHash, hash);
		} catch (error) {
			throw error instanceof StudyInputError ? error : new StudyInputError(error instanceof Error ? error.message : String(error));
		}
	}

	const api = {
		library: (): Library => store.readLibrary(),

		createSubject: (name: unknown) => guard(() => change((lib) => { const r = createSubject(lib, name); const field = r.created ? guessField(r.subject.name) : undefined; return { library: field ? setField(r.library, r.subject.id, field) : r.library, result: r.subject }; })),
		setColor: (subjectId: string, color: number | null) => guard(() => change((lib) => ({ library: setColor(lib, subjectId, color), result: undefined }))),
		setField: (subjectId: string, field: string) => guard(() => change((lib) => ({ library: setField(lib, subjectId, field), result: undefined }))),
		/** Deadlines (Task 4): validated in the pure core; every edit writes the whole library back. */
		addDeadline: (input: NewDeadline) => guard(() => change((lib) => { const r = addDeadline(lib, input); return { library: r.library, result: r.deadline }; })),
		editDeadline: (id: string, patch: { title?: unknown; due?: unknown; kind?: unknown }) => guard(() => change((lib) => ({ library: editDeadline(lib, id, patch), result: undefined }))),
		removeDeadline: (id: string) => guard(() => change((lib) => ({ library: removeDeadline(lib, id), result: undefined }))),
		toggleDeadline: (id: string) => guard(() => change((lib) => ({ library: toggleDeadline(lib, id), result: undefined }))),
		createTopic: (subjectId: string, name: unknown, parentId?: string | null) => guard(() => { const topic = change((lib) => { const r = createTopic(lib, subjectId, name, parentId); return { library: r.library, result: r.topic }; }); reconcileLinks(); return topic; }),
		/** Reparent a topic, keeping its order; every tree rule is validated in the pure core. */
		moveTopic: (id: string, parentId: string | null) => guard(() => change((lib) => {
			const error = validateMove(lib, id, parentId);
			if (error) throw new StudyInputError(error);
			return { library: { ...lib, topics: lib.topics.map((t) => (t.id === id ? { ...t, parentId } : t)) }, result: undefined };
		})),
		/** 02-T161: promote a topic's idea into a child topic; notes/cards are copied, the parent keeps its own. */
		promoteIdeaToSubtopic: (target: { subjectId: string; topicId: string }, ideaId: string) => guard(() => change((lib) => {
			const redirected = lib.ideaRedirects?.[ideaId];
			const r = promoteIdea(lib, target, ideaId);
			if (!redirected) copyScopeDocs(target.topicId, r.topic.id, r.topic.name);
			return { library: r.library, result: r.topic };
		})),
		renameSubject: (id: string, name: unknown) => guard(() => change((lib) => ({ library: renameSubject(lib, id, name), result: undefined }))),
		/** T184: an optional instructor name, saved like other subject fields (persist + sources-changed). */
		setInstructor: (id: string, instructor: unknown) => guard(() => change((lib) => ({ library: setInstructor(lib, id, instructor), result: undefined }))),
		/** T184: hide/unhide a subject on the 3D map; never persisted as a truthy string. */
		setHiddenInMap: (id: string, hidden: unknown) => guard(() => change((lib) => ({ library: setHiddenInMap(lib, id, hidden === true), result: undefined }))),
		renameTopic: (id: string, name: unknown) => guard(() => change((lib) => ({ library: renameTopic(lib, id, name), result: undefined }))),
		deleteSubject: (id: string) => guard(() => {
			const lib = store.readLibrary();
			const topicIds = lib.topics.filter((t) => t.subjectId === id).map((t) => t.id);
			change((l) => withRemoval(deleteSubject(l, id)));
			dropScopeDocs([id, ...topicIds]);
			pruneStoredLinks();
		}),
		deleteTopic: (id: string, mode: DeleteMode = "promote") => guard(() => {
			const lib = store.readLibrary();
			const topic = lib.topics.find((t) => t.id === id);
			if (!topic) throw new StudyInputError("That topic no longer exists.");
			const promotedTo = topic.parentId ?? topic.subjectId;
			change((l) => {
				const r = deleteTopic(l, id, mode);
				if (mode === "promote") rekeyScopeDocs(id, promotedTo);
				return withRemoval(r);
			});
			if (mode === "cascade") dropScopeDocs([id, ...descendantTopicIds(lib, id)]);
			pruneStoredLinks();
		}),
		setContext: (target: { subjectId: string; topicId?: string }, context: string) => guard(() => change((lib) => ({ library: setContext(lib, target, context), result: undefined }))),

		// ── Cross-subject links (T162 / T183) ─────────────────────────────────────
		/** All links plus likely-same SUGGESTIONS (never persisted); dangling endpoints are pruned on read.
		 *  T183: related matches from the name matcher are included as calm link chips. */
		links: (): { links: StudyLink[]; suggestions: LinkSuggestion[] } => {
			const file = readLinks();
			const lib = store.readLibrary();
			const seen = new Set<string>();
			const suggestions: LinkSuggestion[] = [];
			for (const s of [...matchTopicsToLinks(lib, file).related, ...suggestSameLinks(lib, file.links)]) {
				const key = pairKey(s.a, s.b);
				if (seen.has(key)) continue;
				seen.add(key);
				suggestions.push(s);
			}
			return { links: file.links, suggestions };
		},
		/** T183: reconcile automatic links after a topic is created/renamed (and on demand at startup). */
		syncAutoLinks: (): { links: StudyLink[]; created: number; removed: number } => {
			const r = reconcileLinks();
			return { links: r.links.links, created: r.created, removed: r.removed };
		},
		/** T183: a dismissed suggestion never comes back (pair keys persist in links.json). */
		dismissLinkSuggestion: (a: unknown, b: unknown): { dismissed: string[] } => {
			const endpoint = (raw: unknown) => {
				if (!raw || typeof raw !== "object") throw new StudyInputError("Both endpoints are required.");
				return raw as LinkEndpoint;
			};
			const next = dismissLinkPair(readLinks(), endpoint(a), endpoint(b));
			store.writeLinks(next);
			return { dismissed: next.dismissed ?? [] };
		},
		/** Add a validated link. A duplicate pair is a no-op returning the existing link (stable id). */
		addLink: (input: { a: unknown; b: unknown; relation: unknown }): { link: StudyLink; links: StudyLink[] } => guard(() => {
			const link = validateLink(store.readLibrary(), input);
			const file = readLinks();
			const r = addLinkRule(file, link);
			if (r.links !== file) store.writeLinks(r.links);
			return { link: r.link, links: r.links.links };
		}),
		removeLink: (id: string): { links: StudyLink[] } => guard(() => {
			if (typeof id !== "string" || !id) throw new StudyInputError("id is required.");
			const file = readLinks();
			if (!file.links.some((l) => l.id === id)) throw new StudyInputError("That link no longer exists.");
			const next = removeLinkRule(file, id);
			store.writeLinks(next);
			return { links: next.links };
		}),
		setRelation: (id: string, relation: LinkRelation): { link: StudyLink; links: StudyLink[] } => guard(() => {
			const r = setRelationRule(readLinks(), id, relation);
			store.writeLinks(r.links);
			return { link: r.link, links: r.links.links };
		}),

		/** Add a PDF from its bytes to a scope. Idempotent per (file, scope); the stored copy is shared across scopes. */
		async addMaterial(input: { bytes: Uint8Array; fileName: string; scope: StudyScope; tags?: Partial<MaterialTags> }): Promise<{ material: Material; created: boolean; alreadyStored: boolean }> {
			const bytes = Buffer.from(input.bytes);
			if (bytes.length > MAX_MATERIAL_BYTES) throw new StudyInputError(`That file is larger than ${MAX_MATERIAL_BYTES / 1024 / 1024} MB.`);
			// A text note can legitimately mention "%PDF-" in its body; only a
			// non-text filename with the PDF header is a PDF candidate.
			if (isTextName(input.fileName) || !bytes.subarray(0, 1024).includes(PDF_MAGIC)) return addText(bytes, input);
			const hash = sha256Of(bytes);
			const wasStored = store.hasMaterial(hash);
			const stored = store.saveMaterial(hash, bytes);
			let pageCount: number;
			try {
				pageCount = await pdf.pageCount(store.materialPath(hash));
			} catch (error) {
				if (stored) store.deleteFile(hash); // never keep a copy that cannot be read
				throw new StudyInputError(`Could not read that PDF: ${error instanceof Error ? error.message : String(error)}`);
			}
			try {
				return guard(() => change((lib) => {
					const r = addMaterial(lib, { sha256: hash, fileName: path.basename(input.fileName.replace(/\\/g, "/")), pageCount, bytes: bytes.length, scope: input.scope, ...(input.tags ? { tags: input.tags } : {}) });
					return { library: r.library, result: { material: r.material, created: r.created, alreadyStored: wasStored || r.shared } };
				}));
			} catch (error) {
				if (stored && !store.readLibrary().materials.some((m) => m.sha256 === hash)) store.deleteFile(hash);
				throw error;
			}
		},
		/** Replace the text of a text material, preserving its scope and meta. */
		editText,
		/** Ideas: fold new ones into a topic's (or the subject's) list. */
		addIdeas: (target: { subjectId: string; topicId?: string }, incoming: readonly IncomingIdea[]) => guard(() => change((lib) => ({ library: setIdeas(lib, target, mergeIdeas(ideasOf(lib, target), incoming)), result: undefined }))),
		/** Topic suggestions for a subject-wide file. */
		suggestTopics: (materialId: string, topics: readonly SuggestedTopic[]) => guard(() => change((lib) => { const r = addSuggestion(lib, materialId, topics); return { library: r.library, result: r.suggestion }; })),
		acceptSuggestion: (id: string, edits?: Record<number, string | SuggestionEdit>) => guard(() => change((lib) => { const r = acceptSuggestion(lib, id, edits); return { library: r.library, result: r.topics }; })),
		addIdea: (target: { subjectId: string; topicId?: string }, idea: { name: string; summary?: string }) => guard(() => change((lib) => ({ library: addIdea(lib, target, idea), result: undefined }))),
		editIdea: (target: { subjectId: string; topicId?: string }, id: string, patch: { name?: string; summary?: string }) => guard(() => change((lib) => ({ library: editIdea(lib, target, id, patch), result: undefined }))),
		removeIdea: (target: { subjectId: string; topicId?: string }, id: string) => guard(() => {
			change((lib) => ({ library: removeIdea(lib, target, id), result: undefined }));
			pruneStoredLinks();
		}),
		linkMaterial: (materialId: string, to: { topicId?: string; newTopicName?: string }) => guard(() => change((lib) => { const r = linkMaterial(lib, materialId, to); return { library: r.library, result: { topicId: r.topicId, material: r.material } }; })),
		assignMaterial: (materialId: string, to: { topicId?: string; newTopicName?: string }) => guard(() => change((lib) => { const r = assignMaterial(lib, materialId, to); return { library: r.library, result: { topicId: r.topicId, material: r.material } }; })),
		dismissSuggestion: (id: string) => guard(() => change((lib) => ({ library: dismissSuggestion(lib, id), result: undefined }))),
		/** Bulk actions filter by subject when given and run sequentially so later accepts see the updated library. */
		acceptAllSuggestions: (subjectId?: string) => guard(() => change((lib) => { const r = acceptAllSuggestions(lib, subjectId); return { library: r.library, result: { topics: r.topics, accepted: r.accepted } }; })),
		dismissAllSuggestions: (subjectId?: string) => guard(() => change((lib) => { const r = dismissAllSuggestions(lib, subjectId); return { library: r.library, result: r.count }; })),
		/** Removes the file, the ideas only it produced and the topics only it made; the stored bytes only when no other material shares the hash. */
		removeMaterial: (id: string) => guard(() => {
			const orphanTopics = topicsOnlyFrom(store.readLibrary(), id);
			change((lib) => { const r = removeMaterial(dropIdeasOnlyFrom(lib, id), id); return withRemoval(r); });
			for (const topicId of orphanTopics) {
				if (store.readLibrary().topics.some((t) => t.id === topicId)) api.deleteTopic(topicId, "promote");
			}
		}),
		moveMaterial: (id: string, scope: StudyScope) => guard(() => change((lib) => ({ library: moveMaterial(lib, id, scope), result: undefined }))),
		/** T185: set role/source/year/kind/note on one or many files (bulk edit); only those files change. */
		setMaterialTags: (ids: readonly string[], patch: unknown) => guard(() => change((lib) => ({ library: bulkApplyTags(lib, ids, patch as Partial<MaterialTags>), result: undefined }))),
		/** T185: merge the per-file topic proposals of one upload batch into a single deduplicated suggestion. */
		suggestBatch: (batchId: string, proposals: ReadonlyArray<{ materialId: string; topics: readonly SuggestedTopic[] }>) => guard(() => change((lib) => {
			const files = proposals.flatMap((p) => { const m = lib.materials.find((x) => x.id === p.materialId); return m ? [{ materialId: m.id, role: tagsOf(m).role, topics: p.topics }] : []; });
			if (!files.length) return { library: lib, result: null };
			const merged = mergeBatchSuggestions(files, batchId, lib.topics.filter((t) => t.subjectId === lib.materials.find((m) => m.id === files[0]!.materialId)!.scope.subjectId));
			const r = addSuggestion(lib, merged.materialIds[0]!, merged.topics, undefined, undefined, { batchId, materialIds: merged.materialIds });
			return { library: r.library, result: r.suggestion };
		})),
		/** Save a material's editable lecture details (validated in the pure core). */
		setMaterialMeta: (id: string, meta: unknown) => guard(() => change((lib) => ({ library: setMaterialMeta(lib, id, readMaterialMeta(meta)), result: undefined }))),
		/** T159: record a background topic digest's outcome; a missing file is a no-op. */
		setDigestStatus: (id: string, status: MaterialDigest["status"], error?: string) => guard(() => change((lib) => {
			if (!lib.materials.some((x) => x.id === id)) return { library: lib, result: undefined };
			const digest: MaterialDigest = { status, at: new Date().toISOString(), ...(error ? { error: String(error).slice(0, 500) } : {}) };
			return { library: { ...lib, materials: lib.materials.map((x) => x.id === id ? { ...x, digest } : x) }, result: undefined };
		})),

		/**
		 * FIX B1 — create a note in ONE call: name + subject + text together, no
		 * untitled intermediate material and no second `set-meta` round trip.
		 * The `.md` file in `<data>/notes` is written in the same synchronous
		 * transaction as the library index. A taken name is suffixed, never
		 * silently overwritten, and an identical text never re-points another
		 * note (see the note identity rule in core/study/model.ts).
		 */
		createNote(input: { subjectId: string; topicId?: string; name: unknown; subject: unknown; text: string }): {
			material: Material; library: Library; fileName: string; folder: string; duplicate: boolean;
		} {
			return guard(() => {
				if (typeof input.text !== "string") throw new StudyInputError("The note text must be text.");
				const bytes = Buffer.from(input.text, "utf8");
				if (bytes.includes(0)) throw new StudyInputError("A note must be text.");
				if (bytes.length > MAX_TEXT_BYTES) throw new StudyInputError(`That note is larger than ${MAX_TEXT_BYTES / 1024 / 1024} MB.`);
				const name = sanitizeNoteName(input.name);
				const subject = sanitizeNoteName(input.subject, "");
				const hash = sha256Of(bytes);
				const pages = textPages(input.text);
				const date = new Date().toISOString().slice(0, 10);
				return change((lib) => {
					const scope = { subjectId: input.subjectId, ...(input.topicId ? { topicId: input.topicId } : {}) };
					const used = [...store.noteNames(), ...lib.materials.map((m) => m.fileName)];
					const picked = uniqueNoteFileName(noteFileName(name, date), used);
					store.saveMaterial(hash, bytes, "txt");
					store.writeNote(picked.fileName, serializeNoteFile({ subject, title: name, date }, input.text));
					if (!store.readMemory(hash).read.length) {
						const outline = textOutline(pages);
						store.writeMemory(hash, recordBatch(store.readMemory(hash), { pages: pages.map((text, i) => ({ n: i + 1, text })), summary: outline.summary, concepts: outline.concepts, toc: outline.toc }));
					}
					const r = addMaterial(lib, { sha256: hash, fileName: picked.fileName, pageCount: pages.length, bytes: bytes.length, scope, kind: "text" });
					const library = setMaterialMeta(r.library, r.material.id, { source: "notes", kind: "other", title: name, date });
					const material = library.materials.find((m) => m.id === r.material.id) ?? r.material;
					return { library, result: { material, library, fileName: picked.fileName, folder: store.notesDir(), duplicate: !picked.unique } };
				});
			});
		},

		/** Resolved folder and current file names, for the save dialog and Settings. */
		noteFolder(): { path: string; files: string[] } {
			return { path: store.notesDir(), files: store.noteNames() };
		},

		/** FIX B2 — every stored note image, for the editor's attachment picker. */
		noteAttachments(): { name: string; url: string }[] {
			return store.noteImageNames().map((file) => ({
				name: file,
				url: `/api/study/note-image/${file.replace(/\.[a-z0-9]+$/i, "")}`,
			}));
		},

		/** FIX B2 — user templates from `<notes>/templates/*.md`, merged by the UI with built-ins. */
		userTemplates(): NoteTemplate[] {
			return store.templateNames().map((file) => {
				const text = store.readTemplate(file);
				const parsed = parseFrontmatter(text);
				const id = file.replace(/\.md$/i, "");
			return {
					id,
					label: String(parsed.frontmatter.title ?? parsed.frontmatter.label ?? id),
					description: String(parsed.frontmatter.description ?? "Your template"),
					markdown: stripFrontmatter(text),
				};
			});
		},

		/** FIX B2 — server-side note search over the filed Markdown notes. */
		noteSearch(query: string) {
			const docs: NoteDocument[] = store.readLibrary().materials
				.filter((material) => /\.md$/i.test(material.fileName))
				.map((material) => ({
					id: material.id,
					title: String(material.meta?.title ?? "") || material.fileName.replace(/\.md$/i, ""),
					subjectId: material.scope.subjectId,
					text: readSafeNoteText(store, material),
				}));
			return searchNotes(docs, query);
		},

		/**
		 * T129 — replace a note material's text. Hash the new bytes, store them once, remember the
		 * virtual pages, and update ONLY the named material. The old stored copy is reclaimed when
		 * nothing else references it (a shared hash is kept).
		 */
		saveNoteText(materialId: string, text: string): { material: Material; library: Library } {
			return guard(() => {
				const before = store.readLibrary();
				const existing = before.materials.find((m) => m.id === materialId);
				if (!existing) throw new StudyInputError("That file no longer exists.");
				// The legacy note endpoint must apply the same guard as the text route:
				// a PDF or filed media material has no editable text body.
				if (existing.kind !== "text") throw new StudyInputError("Only notes can have their text edited.");
				const oldHash = existing.sha256;
				const bytes = Buffer.from(text, "utf8");
				if (bytes.includes(0)) throw new StudyInputError("A note must be text.");
				const hash = sha256Of(bytes);
				store.saveMaterial(hash, bytes, "txt");
				const pages = textPages(text);
				if (!store.readMemory(hash).read.length) {
					const outline = textOutline(pages);
					store.writeMemory(hash, recordBatch(store.readMemory(hash), { pages: pages.map((page, i) => ({ n: i + 1, text: page })), summary: outline.summary, concepts: outline.concepts, toc: outline.toc }));
				}
				const result = change((lib) => {
					const library = replaceMaterialText(lib, materialId, text, { hash, bytes: bytes.length, pageCount: pages.length });
					const material = library.materials.find((m) => m.id === materialId)!;
					mirrorNoteFile(material, lib, text);
					return { library, result: { material, library } };
				});
				reclaimOldHash(oldHash, hash);
				return result;
			});
		},

		/** T129 — store a pasted note image by content hash; crash-safe and idempotent. */
		saveNoteImage(bytes: Uint8Array, mimeType: string): { hash: string; url: string; mimeType: string } {
			return guard(() => {
				const ext = NOTE_IMAGE_MIME[mimeType];
				if (!ext) throw new StudyInputError("Only PNG, JPEG, WebP and GIF images can be pasted.");
				const hash = sha256Of(bytes);
				store.saveNoteImage(hash, ext, bytes);
				return { hash, url: `/api/study/note-image/${hash}`, mimeType };
			});
		},
		noteImage(hash: string): { bytes: Buffer; mimeType: string } | null {
			const found = store.readNoteImage(hash, Object.values(NOTE_IMAGE_MIME));
			return found ? { bytes: found.bytes, mimeType: NOTE_IMAGE_EXT[found.ext] ?? "application/octet-stream" } : null;
		},

		material(id: string): Material {
			return store.readLibrary().materials.find((m) => m.id === id) ?? (() => { throw new StudyInputError("That file no longer exists."); })();
		},

		// ── Page memory and images ─────────────────────────────────────────────
		readMemory: (hash: string): MaterialMemory => store.readMemory(hash),
		writeMemory: (hash: string, memory: MaterialMemory) => store.writeMemory(hash, memory),

		/** Answer from page memory; pages never stored are fetched (text only, no model call) and remembered. */
		async lookupPages(hash: string, input: { query?: string; pages?: readonly number[] }): Promise<{ memory: MaterialMemory; result: ReturnType<typeof lookup> }> {
			let memory = store.readMemory(hash);
			let result = lookup(memory, input);
			if (result.kind === "pages" && result.missing.length) {
				const fetched = await pdf.texts(store.materialPath(hash), result.missing.slice(0, 12));
				memory = recordPages(memory, fetched.map((p) => ({ n: p.page, text: p.text })));
				store.writeMemory(hash, memory);
				result = lookup(memory, input);
			}
			return { memory, result };
		},

		/** A page image (cached; rendered on first use). The text rides along only on a fresh render. */
		async pageImage(hash: string, n: number): Promise<PageImage> {
			const cached = store.readPage(hash, n);
			if (cached) return cached;
			const [page] = await pdf.render(store.materialPath(hash), { pages: [n], dpi: 110, format: "jpeg" });
			if (!page) throw new StudyInputError(`Page ${n} does not exist in this file.`);
			const image: PageImage = { bytes: Buffer.from(page.image, "base64"), mimeType: page.mimeType, width: page.width, height: page.height };
			store.savePage(hash, n, image);
			return image;
		},
		/**
		 * A figure crop: render just this page at crop resolution (the 110 dpi
		 * cache is for whole-page display, not for a diagram), then cut the
		 * fractional region out with canvas and encode PNG. Not cached as a
		 * page image — the crop belongs to the chat's image snapshots.
		 */
		async pageFigure(hash: string, n: number, region: FigureRegion): Promise<PageImage> {
			if (!Number.isInteger(n) || n < 1) throw new StudyInputError("Page must be a 1-based whole number.");
			if (!(region.w > 0 && region.h > 0)) throw new StudyInputError("The figure region has no area.");
			const [page] = await pdf.render(store.materialPath(hash), { pages: [n], dpi: 200, format: "png" });
			if (!page) throw new StudyInputError(`Page ${n} does not exist in this file.`);
			const { createCanvas, loadImage } = await import("@napi-rs/canvas");
			const rendered = await loadImage(Buffer.from(page.image, "base64"));
			const x = Math.min(rendered.width - 1, Math.max(0, Math.floor(region.x * rendered.width)));
			const y = Math.min(rendered.height - 1, Math.max(0, Math.floor(region.y * rendered.height)));
			const w = Math.max(1, Math.min(rendered.width - x, Math.ceil(region.w * rendered.width)));
			const h = Math.max(1, Math.min(rendered.height - y, Math.ceil(region.h * rendered.height)));
			const canvas = createCanvas(w, h);
			const ctx = canvas.getContext("2d");
			ctx.drawImage(rendered, x, y, w, h, 0, 0, w, h);
			return { bytes: await canvas.encode("png"), mimeType: "image/png", width: w, height: h };
		},
		savePageImages(hash: string, pages: Array<{ page: number; image: string; mimeType: "image/jpeg" | "image/png"; width: number; height: number }>): void {
			for (const p of pages) store.savePage(hash, p.page, { bytes: Buffer.from(p.image, "base64"), mimeType: p.mimeType, width: p.width, height: p.height });
		},
		/** Extract the text of pages (no model) into the file's memory; returns how many pages had text. */
		async extractText(hash: string, pages: readonly number[]): Promise<number> {
			const fetched = await pdf.texts(store.materialPath(hash), pages);
			store.writeMemory(hash, recordPages(store.readMemory(hash), fetched.map((p) => ({ n: p.page, text: p.text }))));
			return fetched.filter((p) => p.text.trim()).length;
		},
		/** Where each piece of text sits on a page (empty for text files, scanned pages, or no engine support). */
		async pageTextRuns(hash: string, n: number): Promise<TextRun[]> {
			if (!pdf.textBoxes || !store.hasMaterial(hash)) return [];
			try { return await pdf.textBoxes(store.materialPath(hash), n); } catch { return []; }
		},
		prunePages: (hash: string, pinned: ReadonlySet<number>) => store.prunePages(hash, pinned),
		materialPath: (hash: string) => store.materialPath(hash),
		/** The managed copy of filed image/audio material, named `<sha>.<ext>` (PDFs/text stay untouched). */
		mediaPath: (hash: string, ext: MediaExtension) => store.mediaPath(hash, ext),
		/** Startup safety net: remove stored files no material references. */
		sweep: () => store.sweepUnreferenced(store.readLibrary()),
	};
	// Compat: old notes lived only as hash blobs in materials/. Materialise a
	// real .md copy in <data>/notes on startup. Never overwrite an existing file.
	try { store.ensureNoteFiles(store.readLibrary()); }
	catch (error) { console.error("[study] note-file migration was skipped:", error); }
	return api;
}

export type StudyService = ReturnType<typeof createStudyService>;
