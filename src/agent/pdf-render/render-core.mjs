/**
 * PDF page rasterization (pdfjs paints, Skia hosts) in plain ESM, so the same code runs inside the
 * render worker (next dev: straight from source; packaged: bundled by build-backend) and, as the
 * fallback, on the main thread. No static imports: heavy modules load on first use.
 */

/** Decimal megapixels: at four bytes per pixel this is about 61 MiB per
 *  page canvas, before pdfjs/Skia's other working memory. */
export const MAX_PDF_CANVAS_PIXELS = 16_000_000;
export const MAX_PDF_CANVAS_SIDE = 8192;

/** Plan the allocation from the scale-1 viewport (including PDF rotation).
 *  Keep ordinary DPI/ceil arithmetic unchanged; oversized pages lose scale,
 *  never gain it. Exported as a pure seam so extreme geometry needs no canvas. */
export function pdfCanvasGeometry(baseWidth, baseHeight, dpi) {
	if (![baseWidth, baseHeight].every((n) => Number.isFinite(n) && n > 0)) {
		throw new Error("PDF page dimensions must be finite and positive");
	}
	if (!Number.isFinite(dpi) || dpi <= 0 || dpi / 72 === 0) {
		throw new Error("PDF render DPI must be finite and positive");
	}
	// Limit sides first, so the area calculation cannot overflow even when
	// the unscaled page dimensions or requested DPI are enormous.
	let scale = Math.min(dpi / 72, MAX_PDF_CANVAS_SIDE / baseWidth, MAX_PDF_CANVAS_SIDE / baseHeight);
	const area = (baseWidth * scale) * (baseHeight * scale);
	if (area > MAX_PDF_CANVAS_PIXELS) scale *= Math.sqrt(MAX_PDF_CANVAS_PIXELS / area);
	const dimensions = (s) => ({
		width: Math.max(1, Math.ceil(baseWidth * s)),
		height: Math.max(1, Math.ceil(baseHeight * s)),
	});
	const fits = ({ width, height }) =>
		width <= MAX_PDF_CANVAS_SIDE && height <= MAX_PDF_CANVAS_SIDE && width * height <= MAX_PDF_CANVAS_PIXELS;
	// Ceil can put an otherwise bounded floating-point viewport over budget.
	// Find a safe scale rather than clipping the viewport or allocating first.
	if (!fits(dimensions(scale))) {
		let low = 0;
		let high = scale;
		for (let i = 0; i < 64; i++) {
			const mid = low + (high - low) / 2;
			if (fits(dimensions(mid))) low = mid;
			else high = mid;
		}
		scale = low;
	}
	if (scale <= 0 || baseWidth * scale === 0 || baseHeight * scale === 0) {
		throw new Error("PDF page dimensions cannot be rendered at a positive scale");
	}
	return { scale, ...dimensions(scale) };
}

/** pdfjs polyfills Path2D/DOMMatrix itself via process.getBuiltinModule + createRequire(import.meta.url),
 *  which silently fails once bundled: "Path2D is not defined", then "document.createElement".
 *  Install the globals from @napi-rs/canvas ourselves, before pdfjs loads, and give it a canvas factory. */
export async function installNodeCanvasGlobals() {
	const canvas = await import("@napi-rs/canvas");
	const g = globalThis;
	if (!g.Path2D) g.Path2D = canvas.Path2D;
	if (!g.DOMMatrix) g.DOMMatrix = canvas.DOMMatrix;
	if (!g.ImageData) g.ImageData = canvas.ImageData;
}

/** Canvas factory for pdfjs that never touches `document` (pdfjs `CanvasFactory` option). */
export async function nodeCanvasFactory() {
	const { createCanvas } = await import("@napi-rs/canvas");
	return class NodeCanvasFactory {
		create(width, height) {
			if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
			const canvas = createCanvas(width, height);
			return { canvas, context: canvas.getContext("2d") };
		}
		reset(c, width, height) { if (c.canvas) { c.canvas.width = width; c.canvas.height = height; } }
		destroy(c) { if (c.canvas) c.canvas.width = c.canvas.height = 0; c.canvas = null; c.context = null; }
	};
}

/** Load everything a render needs (the worker reports ready only after this succeeds). */
export async function loadRenderer() {
	await installNodeCanvasGlobals();
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { createCanvas } = await import("@napi-rs/canvas");
	return { pdfjs, createCanvas, CanvasFactory: await nodeCanvasFactory() };
}

/**
 * Render the job's pages (1-based, out-of-range skipped), opening the document once.
 * job: { pdfPath, pages, dpi, format: "png"|"jpeg", fontDir, workerSrc? }
 * Returns [{ page, bytes, width, height }].
 */
export async function renderJob(job, renderer) {
	const { pdfjs, createCanvas, CanvasFactory } = renderer ?? await loadRenderer();
	const { readFile } = await import("node:fs/promises");
	if (job.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = job.workerSrc;
	const data = new Uint8Array(await readFile(job.pdfPath));
	// Standard-font data as a directory path (without it pdfjs renders non-embedded
	// standard fonts via fallback); verbosity 0 = errors only (JBIG2 noise on scans).
	const task = pdfjs.getDocument({ data, standardFontDataUrl: job.fontDir, verbosity: 0, CanvasFactory });
	try {
		const doc = await task.promise;
		const out = [];
		for (const n of job.pages) {
			if (n < 1 || n > doc.numPages) continue;
			const page = await doc.getPage(n);
			const base = page.getViewport({ scale: 1 });
			const geometry = pdfCanvasGeometry(base.width, base.height, job.dpi);
			const canvas = createCanvas(geometry.width, geometry.height);
			const ctx = canvas.getContext("2d");
			if (job.format === "jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, geometry.width, geometry.height); } // JPEG has no alpha
			await page.render({ canvasContext: ctx, canvas, viewport: page.getViewport({ scale: geometry.scale }) }).promise;
			const bytes = job.format === "jpeg" ? await canvas.encode("jpeg", 82) : await canvas.encode("png");
			out.push({ page: n, bytes, width: geometry.width, height: geometry.height });
			page.cleanup();
		}
		return out;
	} finally {
		await task.destroy().catch(() => {});
	}
}
