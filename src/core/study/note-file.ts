/**
 * T129 — pure "replace a note material's text" rule. No IO, no node builtins:
 * the server injects the real SHA-256/byte helpers (and calls this through
 * `saveNoteText`), while tests can inject deterministic values.
 *
 * The library is never mutated: a fresh `Library` and a fresh target
 * `Material` are returned, every other material and scope is left as-is.
 */
import { textPages } from "../study/text-material.ts";
import type { Library, Material } from "../study/model.ts";

/** Injected seams. All are optional; the defaults are browser-safe. */
export interface ReplaceMaterialTextMake {
	/** Hash of the new text. The server passes the real SHA-256 hex string. */
	hash?: string;
	/** Stored byte length of the new text. */
	bytes?: number;
	/** Virtual page count of the new text. */
	pageCount?: number;
}

/** UTF-8 byte length without `Buffer` (browser-safe). */
function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

/**
 * A deterministic, browser-safe fallback hash. The production server NEVER
 * uses it — it injects `sha256Of`; the fallback only keeps this pure helper
 * usable on its own (e.g. tests that do not care about the hash algorithm).
 */
function fallbackHash(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x01000193;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193) >>> 0;
		b = Math.imul(b + code + i, 0x85ebca6b) >>> 0;
	}
	const half = (value: number) => value.toString(16).padStart(8, "0");
	return half(a) + half(b) + half(Math.imul(a ^ b, 0xc2b2ae35) >>> 0) + half((a + b) >>> 0)
		+ half(b ^ 0x5bd1e995) + half(a ^ 0x27d4eb2f) + half(Math.imul(a, 0x165667b1) >>> 0) + half(b >>> 1);
}

/**
 * Replace the text of material `id`: update its `sha256`, `bytes` and
 * `pageCount` to describe `next`. Unknown ids throw. The input library and
 * every other material (and all scopes) are untouched.
 */
export function replaceMaterialText(
	library: Library,
	id: string,
	next: string,
	make: ReplaceMaterialTextMake = {},
): Library {
	if (typeof next !== "string") throw new Error("Note text must be text.");
	const index = library.materials.findIndex((m) => m.id === id);
	if (index < 0) throw new Error("That file no longer exists.");
	const before = library.materials[index]!;
	const text = next;
	const hash = make.hash ?? fallbackHash(text);
	const bytes = make.bytes ?? utf8Bytes(text);
	const pageCount = make.pageCount ?? textPages(text).length;
	const updated: Material = {
		...before,
		sha256: hash,
		bytes,
		pageCount,
		kind: "text",
	};
	const materials = library.materials.slice();
	materials[index] = updated;
	return { ...library, materials };
}
