/** Shared pdf.js document cache: one download+parse per material across tiles/tabs. Client-only. */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { createDocCache, retryRead } from "./pdf-virtual";

type PdfLib = typeof import("pdfjs-dist");
export interface OpenedPdf { pdfjs: PdfLib; document: PDFDocumentProxy }

const CHUNK = 262144;

const cache = createDocCache<OpenedPdf>((key) => {
	let task: ReturnType<PdfLib["getDocument"]> | undefined;
	const abort = new AbortController();
	const promise = (async () => {
		const pdfjs = await import("pdfjs-dist");
		// The worker ships as a static asset of the export (served over app://lh/ too).
		pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
		const url = `/api/study/materials/${encodeURIComponent(key)}/file`;
		const read = async (begin: number, end: number) => {
			const response = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: abort.signal });
			if (!response.ok) throw new Error(`Could not load the file (${response.status}).`);
			return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
		};
		// pdf.js only ranges over http(s) URLs, never the desktop app:// scheme,
		// so the byte ranges are fetched here and handed to it.
		const first = await read(0, CHUNK);
		const total = Number(first.response.headers.get("content-range")?.split("/")[1]);
		const options = { disableAutoFetch: true, disableStream: true, rangeChunkSize: CHUNK };
		let opened = false;
		let fail: (error: unknown) => void = () => {};
		const failed = new Promise<never>((_, reject) => { fail = reject; });
		if (first.response.status === 206 && total > first.bytes.length) {
			const range = new pdfjs.PDFDataRangeTransport(total, first.bytes);
			range.requestDataRange = (begin: number, end: number) => {
				void retryRead(() => read(begin, end), (failures) => abort.signal.aborted || (!opened && failures >= 3))
					.then(({ bytes }) => range.onDataRange(begin, bytes), fail);
			};
			range.abort = () => abort.abort();
			abort.signal.throwIfAborted();
			task = pdfjs.getDocument({ ...options, range });
		} else {
			abort.signal.throwIfAborted();
			task = pdfjs.getDocument({ ...options, data: first.bytes });
		}
		const document = await Promise.race([task.promise, failed]);
		opened = true;
		return { pdfjs, document };
	})();
	return { promise, destroy() { abort.abort(); void task?.destroy(); } };
});

export const acquirePdf = (materialKey: string) => cache.acquire(materialKey);
