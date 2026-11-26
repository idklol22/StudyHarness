/**
 * Diagram Design vendor registry + guide loader (T67).
 *
 * The skill under src/agent/skills/diagram-design/ is a read-only, byte-for-byte
 * vendored MIT asset. It is discovered with fs.readdirSync/readFileSync at
 * runtime rather than imported, so next.config.ts explicitly traces the whole
 * directory and scripts/build-server.mjs sanity-checks it in the packaged
 * payload. A missing asset (partial build) degrades to an empty registry /
 * null guide instead of crashing module load.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";

export interface DiagramType {
	id: string;
	title: string;
	bestFor: string;
}

const TYPE_FILE = /^type-[a-z0-9-]+\.md$/;
const SAFE_ID = /^[a-z0-9-]+$/;
// Review 01-T67: the spec's "Tests to add" bullet said flowchart lacks
// semantic-patterns, but the Data/API section explicitly lists it among the
// four semantic ids. Data/API is authoritative; that spec bullet was corrected.
const SEMANTIC_IDS = new Set(["flowchart", "process", "data-flow", "architecture"]);
const BASE_GUIDES = ["style-guide.md", "primitives-core.md", "layout-budget.md"] as const;
const CHUNK_SEPARATOR = "\n\n---\n\n";
const MAX_GUIDE_CHARS = 60_000;
const TRUNCATION_MARKER = "\n\n[diagram guide truncated at 60,000 characters]";

/** Pure title fallback: `uml-class` → `Uml class`. */
function titleFromId(id: string): string {
	const spaced = id.replace(/-/g, " ");
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** First sentence of the prose following the H1; empty when there is none. */
function firstSentence(lines: readonly string[], from: number): string {
	const rest = lines.slice(from).join(" ").trim();
	if (!rest) return "";
	const match = /^[\s\S]*?[.!?](?=\s|$)/.exec(rest);
	return (match?.[0] ?? rest).trim();
}

/** Parse one vendored `type-*.md` file. No filesystem access. */
export function parseDiagramTypeFile(text: string, id: string): DiagramType | null {
	if (!text.trim()) return null;
	const lines = text.split(/\r?\n/);
	let title: string | null = null;
	let headingLine = -1;
	let bestFor: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (headingLine < 0) {
			const heading = /^# (.+?)\s*$/.exec(line);
			if (heading) {
				title = (heading[1] ?? "").trim();
				headingLine = i;
			}
		}
		if (bestFor === null) {
			const marked = /^\*\*Best for:\*\*\s*(.*)$/.exec(line);
			if (marked) bestFor = (marked[1] ?? "").trim();
		}
		if (title !== null && bestFor !== null) break;
	}
	const finalTitle = title || titleFromId(id);
	return {
		id,
		title: finalTitle,
		bestFor: bestFor || firstSentence(lines, headingLine + 1) || finalTitle,
	};
}

let cache: readonly DiagramType[] | null = null;

function loadRegistry(): readonly DiagramType[] {
	if (cache) return cache;
	const types: DiagramType[] = [];
	try {
		const dir = path.join(PATHS.diagramDesign, "references");
		for (const name of fs.readdirSync(dir)) {
			if (!TYPE_FILE.test(name)) continue;
			try {
				const text = fs.readFileSync(path.join(dir, name), "utf8");
				const id = name.slice("type-".length, -".md".length);
				const parsed = parseDiagramTypeFile(text, id);
				if (parsed) types.push(parsed);
			} catch {
				// Unreadable/malformed vendor file: skip it, never throw.
			}
		}
	} catch {
		// Missing references/ in a packaged build: empty registry, no crash.
	}
	types.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	cache = types;
	return cache;
}

export const DIAGRAM_TYPES: readonly DiagramType[] = loadRegistry();

function readReference(dir: string, name: string): string | null {
	try {
		return fs.readFileSync(path.join(dir, name), "utf8");
	} catch {
		return null;
	}
}

function joinChunks(chunks: readonly string[]): string {
	return chunks.join(CHUNK_SEPARATOR);
}

/**
 * Cap the guide at MAX_GUIDE_CHARS including the marker. For ids that append
 * semantic-patterns.md last, spend the budget on the type chunk instead of a
 * plain head slice: the ~28k process type would otherwise push the semantic
 * patterns past the cap (while the style guide stays first either way).
 *
 * Review 01-T67 deviation, recorded explicitly: the spec's "truncate the joined
 * text" wording cannot satisfy the requirement that the process guide contains
 * semantic-patterns.md — the joined process guide is ~84.5k chars, so a literal
 * head slice would drop that trailing chunk entirely. Trimming the type chunk
 * keeps the semantic chunk intact, preserves the mandated chunk order, and
 * still enforces the cap; ids without semantics use the literal head slice.
 */
function fitGuide(chunks: readonly string[], trimIndex: number | null): string {
	const joined = joinChunks(chunks);
	if (joined.length <= MAX_GUIDE_CHARS) return joined;
	const headTruncated = joined.slice(0, MAX_GUIDE_CHARS - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
	if (trimIndex === null) return headTruncated;
	const fixedLength = chunks.reduce((sum, chunk, i) => i === trimIndex ? sum : sum + chunk.length, 0)
		+ (chunks.length - 1) * CHUNK_SEPARATOR.length;
	const room = MAX_GUIDE_CHARS - TRUNCATION_MARKER.length - fixedLength;
	if (room <= 0) return headTruncated;
	return joinChunks(chunks.map((chunk, i) => i === trimIndex ? chunk.slice(0, room) : chunk)) + TRUNCATION_MARKER;
}

function buildGuide(id: string): string | null {
	const dir = path.join(PATHS.diagramDesign, "references");
	const names: string[] = [...BASE_GUIDES, `type-${id}.md`];
	const withSemantics = SEMANTIC_IDS.has(id);
	if (withSemantics) names.push("semantic-patterns.md");
	const chunks: string[] = [];
	for (const name of names) {
		const text = readReference(dir, name);
		if (text === null) return null;
		chunks.push(text);
	}
	return fitGuide(chunks, withSemantics ? 3 : null);
}

const guideCache = new Map<string, string | null>();

/** Composed guide for a diagram id, or null for invalid/unknown/absent ids. */
export function diagramGuide(id: string): string | null {
	if (!SAFE_ID.test(id)) return null; // no traversal: ids stay inside references/
	if (guideCache.has(id)) return guideCache.get(id) ?? null;
	const guide = buildGuide(id);
	guideCache.set(id, guide);
	return guide;
}
