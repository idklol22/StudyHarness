/**
 * 01-T149 — the single loader for a library Markdown note. The reader
 * (`components/study/material-reader.tsx`) and the Workspace note tile both
 * use it: every virtual page of a text material is fetched in order and
 * joined, exactly as the reader has always done.
 */
import type { Library, Material } from "@/src/core";

export type NoteFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A filed note is a text material whose name ends in `.md`. */
export function isMarkdownMaterial(material: Material | undefined): material is Material {
	return Boolean(material && material.kind === "text" && /\.md$/i.test(material.fileName));
}

/** Fetch every virtual page of a text material and join them in order. */
export async function loadNoteText(material: Pick<Material, "id" | "pageCount">, fetcher: NoteFetch = fetch): Promise<string> {
	const parts: string[] = [];
	for (let page = 1; page <= Math.max(1, material.pageCount || 1); page++) {
		const response = await fetcher(`/api/study/pages/${encodeURIComponent(material.id)}/${page}?format=text`);
		if (!response.ok) throw new Error("Could not load this note.");
		const data = await response.json() as { text?: string };
		parts.push(data.text ?? "");
	}
	return parts.join("\n");
}

/** Resolve a file id against a library the caller already has in hand. */
export function markdownMaterialIn(library: Library | undefined, id: string): Material | undefined {
	return (library?.materials ?? []).find((m) => m.id === id && isMarkdownMaterial(m));
}

/** Fallback resolver for callers without a library prop: fetch it from the network. */
export async function findMarkdownMaterial(id: string, fetcher: NoteFetch = fetch): Promise<Material | undefined> {
	const response = await fetcher("/api/study/library", { cache: "no-store" });
	if (!response.ok) return undefined;
	const data = await response.json() as { library?: Library };
	return (data.library?.materials ?? []).find((m) => m.id === id && isMarkdownMaterial(m));
}

/** The reader's edit-mode save route: replace a material's text in place. */
export function noteTextSaveUrl(materialId: string): string {
	return `/api/study/materials/${encodeURIComponent(materialId)}/text`;
}
