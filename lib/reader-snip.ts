/** Pure helpers for the compact reader's Snip tool. The citation text is the
 *  same "(file, p. N)" shape the app already uses for material citations. */
import type { ImageContent } from "@earendil-works/pi-ai";

export interface ReaderSnip {
	image: ImageContent;
	materialId: string;
	page: number;
	reference: string;
}

/** A citation label can arrive wrapped in Markdown pipes or backticks (the
 *  same text the citation matcher sees); strip those before formatting. */
export function readerSnipReference(fileName: string, page: number): string {
	const name = fileName.trim().replace(/^[`|]+|[`|]+$/g, "");
	return `(${name}, p. ${page})`;
}

/** One reference per snip, on its own line. Existing draft text is kept. */
export function readerSnipDraft(existing: string, reference: string): string {
	return existing.trim() ? `${existing.trimEnd()}\n${reference}\n` : `${reference}\n`;
}
