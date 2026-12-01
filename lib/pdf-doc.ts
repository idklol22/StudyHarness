/** Shared pdf.js document cache: one download+parse per material across tiles/tabs. Client-only. */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { createDocCache } from "./pdf-virtual";

type PdfLib = typeof import("pdfjs-dist");
export interface OpenedPdf { pdfjs: PdfLib; document: PDFDocumentProxy }

const cache = createDocCache<OpenedPdf>((key) => {
	let task: ReturnType<PdfLib["getDocument"]> | undefined;
	let destroyed = false;
	const promise = (async () => {
		const pdfjs = await import("pdfjs-dist");
		// The worker ships as a static asset of the export (served over app://lh/ too).
		pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
		if (destroyed) throw new Error("closed");
		// Range + streaming against the byte-range /file route; fetch only needed bytes.
		task = pdfjs.getDocument({
			url: `/api/study/materials/${encodeURIComponent(key)}/file`,
			disableAutoFetch: true,
			disableStream: false,
			rangeChunkSize: 262144,
		});
		return { pdfjs, document: await task.promise };
	})();
	return { promise, destroy() { destroyed = true; void task?.destroy(); } };
});

export const acquirePdf = (materialKey: string) => cache.acquire(materialKey);
