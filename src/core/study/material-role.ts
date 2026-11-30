/**
 * T185 material role and tags: whether a file is part of THIS syllabus (`core`) or related
 * `reference` material (past papers, other universities, textbooks), plus its source label, year,
 * kind, upload batch and a free-text note. Pure. Old files have none of these fields and read as
 * core (no library migration, only defaults on read).
 */
import type { Library, Material } from "./model.ts";

export const MATERIAL_ROLES = ["core", "reference"] as const;
export type MaterialRole = (typeof MATERIAL_ROLES)[number];
export const MATERIAL_KINDS = ["lecture", "slides", "past paper", "notes", "assignment", "textbook", "other"] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];

export interface MaterialTags { role: MaterialRole; sourceLabel?: string; year?: number; kind?: MaterialKind; batchId?: string; note?: string }

export const NOTE_MAX = 500;
export const SOURCE_LABEL_MAX = 120;
const BATCH_ID = /^[A-Za-z0-9_-]{1,80}$/;
const blank = (v: unknown) => v === undefined || v === null || v === "";

function text(v: unknown, max: number, what: string): string | undefined {
	if (blank(v)) return undefined;
	if (typeof v !== "string") throw new Error(`${what} must be text.`);
	return v.replace(/\s+/g, " ").trim().slice(0, max) || undefined;
}

/** Validate learner-supplied tags (throws a readable Error). Empty fields clear; unknown fields are ignored. */
export function readMaterialTags(raw: unknown): MaterialTags {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Material tags must be an object.");
	const r = raw as Record<string, unknown>;
	const out: MaterialTags = { role: "core" };
	if (!blank(r.role)) {
		if (r.role !== "core" && r.role !== "reference") throw new Error("Role must be core or reference.");
		out.role = r.role;
	}
	const label = text(r.sourceLabel, SOURCE_LABEL_MAX, "Source label");
	if (label) out.sourceLabel = label;
	if (!blank(r.year)) {
		const y = typeof r.year === "string" && /^\d{4}$/.test(r.year.trim()) ? Number(r.year.trim()) : r.year;
		if (typeof y !== "number" || !Number.isInteger(y) || y < 1900 || y > 2100) throw new Error("Year must be a four-digit year.");
		out.year = y;
	}
	if (!blank(r.kind)) {
		if (!MATERIAL_KINDS.includes(r.kind as MaterialKind)) throw new Error("Choose a valid material kind.");
		out.kind = r.kind as MaterialKind;
	}
	if (!blank(r.batchId)) {
		if (typeof r.batchId !== "string" || !BATCH_ID.test(r.batchId)) throw new Error("Invalid batch id.");
		out.batchId = r.batchId;
	}
	const note = text(r.note, NOTE_MAX, "Context note");
	if (note) out.note = note;
	return out;
}

/** The tags of a material; a file written before T185 reads as core. */
export const tagsOf = (m: Pick<Material, "role" | "sourceLabel" | "year" | "kind" | "batchId" | "note">): MaterialTags => ({
	role: m.role ?? "core",
	...(m.sourceLabel ? { sourceLabel: m.sourceLabel } : {}),
	...(m.year !== undefined ? { year: m.year } : {}),
	...(m.kind && m.kind !== "text" ? { kind: m.kind } : {}),
	...(m.batchId ? { batchId: m.batchId } : {}),
	...(m.note ? { note: m.note } : {}),
});

export const isCore = (m: Pick<Material, "role">): boolean => (m.role ?? "core") === "core";

/** "Past year 2024", "Other university", or "Reference" when nothing says where it came from. */
export const sourceOf = (t: Pick<MaterialTags, "sourceLabel" | "year">): string => t.sourceLabel ?? (t.year !== undefined ? `Past year ${t.year}` : "Reference");

/** The quiet chip on a file row: "Core", "Reference · Past year 2024". */
export const roleLabel = (t: Pick<MaterialTags, "role" | "sourceLabel" | "year">): string => (t.role === "core" ? "Core" : `Reference · ${sourceOf(t)}`);

/** Citation suffix for reference material: "(Past year 2024)"; empty for core. */
export const citationSuffix = (t: Pick<MaterialTags, "role" | "sourceLabel" | "year">): string => (t.role === "reference" ? `(${sourceOf(t)})` : "");

/** Copy of a material with the patch applied (an empty field clears it). The legacy kind "text" is kept unless a kind is set. */
export function applyMaterialTags(material: Material, patch: Partial<MaterialTags>): Material {
	const tags = readMaterialTags({ ...tagsOf(material), ...patch });
	const { role: _r, sourceLabel: _s, year: _y, batchId: _b, note: _n, kind, ...base } = material;
	const nextKind = tags.kind ?? (kind === "text" ? "text" : undefined);
	return {
		...base,
		role: tags.role,
		...(nextKind ? { kind: nextKind } : {}),
		...(tags.sourceLabel ? { sourceLabel: tags.sourceLabel } : {}),
		...(tags.year !== undefined ? { year: tags.year } : {}),
		...(tags.batchId ? { batchId: tags.batchId } : {}),
		...(tags.note ? { note: tags.note } : {}),
	};
}

/** Bulk-edit exactly the named materials; nothing else in the library changes. */
export function bulkApplyTags(lib: Library, ids: readonly string[], patch: Partial<MaterialTags>): Library {
	const wanted = new Set(ids);
	if (!wanted.size) return lib;
	return { ...lib, materials: lib.materials.map((m) => (wanted.has(m.id) ? applyMaterialTags(m, patch) : m)) };
}
