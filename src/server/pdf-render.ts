/**
 * Page rasterization off the backend's main thread: each job runs in a worker_threads worker, so seconds of
 * synchronous canvas work never stall timers or sockets. If the worker cannot start (file or native binding
 * missing), the same code runs on the main thread; errors from the render itself are propagated, not retried.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { renderJob, type RenderedBytes, type RenderJob } from "../agent/pdf-render/render-core.mjs";
import { standardFontsDir } from "../agent/subagents/pdf-ops.ts";

/** Concurrent workers: one for a running OCR job, one left for the slide viewer. */
const MAX_WORKERS = 2;

export const pdfRenderOverride: { workerPath?: string } = {};

/** In the packaged esbuild bundle there is no node_modules tree: build-backend
 *  copies pdfjs's fake worker and standard fonts beside dispatch.mjs (the
 *  utility process's cwd). In dev/Next the externalised package resolves them
 *  itself, so only the bundled layout overrides these paths. */
export function bundledPdfjsRoot(root = process.cwd()): string | null {
	try {
		const directory = path.join(root, "pdfjs");
		return fs.existsSync(path.join(directory, "pdf.worker.mjs")) && fs.statSync(path.join(directory, "standard_fonts")).isDirectory()
			? directory
			: null;
	} catch { return null; }
}

class WorkerUnavailable extends Error {}

let active = 0;
const waiting: Array<() => void> = [];
async function withSlot<T>(run: () => Promise<T>): Promise<T> {
	if (active >= MAX_WORKERS) await new Promise<void>((resolve) => waiting.push(resolve));
	else active++;
	try { return await run(); } finally {
		const next = waiting.shift(); // the slot passes straight to the next job
		if (next) next(); else active--;
	}
}

type WorkerMessage = { type: "ready" | "done" | "error"; pages?: RenderedBytes[]; name?: string; message?: string; stack?: string };

function runInWorker(job: RenderJob): Promise<RenderedBytes[]> {
	return new Promise((resolve, reject) => {
		// cwd-relative like the image workers: the repo root in dev, backend/dist when packaged.
		const file = pdfRenderOverride.workerPath ?? path.join(process.cwd(), "src/agent/pdf-render/render-worker.mjs");
		let worker: Worker;
		try {
			if (!fs.existsSync(file)) throw new Error(`worker file missing: ${file}`);
			worker = new Worker(file, { workerData: job });
		} catch (error) { reject(new WorkerUnavailable(String(error))); return; }
		let ready = false;
		let settled = false;
		const settle = (done: () => void) => {
			if (settled) return;
			settled = true;
			done();
			void worker.terminate();
		};
		const fail = (error: Error) => settle(() => reject(ready ? error : new WorkerUnavailable(error.message)));
		worker.on("message", (m: WorkerMessage) => {
			if (m.type === "ready") ready = true;
			else if (m.type === "done") settle(() => resolve(m.pages!));
			else fail(Object.assign(new Error(m.message), { name: m.name ?? "Error", stack: m.stack }));
		});
		worker.on("error", fail);
		worker.on("exit", (code) => fail(new Error(`PDF render worker exited with code ${code}`)));
	});
}

/** Render pages of the PDF at `pdfPath` (1-based; out-of-range skipped). */
export async function renderPageImages(pdfPath: string, pages: readonly number[], options: { dpi: number; format: "png" | "jpeg" }): Promise<RenderedBytes[]> {
	const bundled = bundledPdfjsRoot();
	const job: RenderJob = {
		pdfPath: path.resolve(pdfPath), pages: [...pages], dpi: options.dpi, format: options.format,
		fontDir: bundled ? path.join(bundled, "standard_fonts") + "/" : standardFontsDir(),
		...(bundled ? { workerSrc: pathToFileURL(path.join(bundled, "pdf.worker.mjs")).href } : {}),
	};
	return withSlot(async () => {
		try { return await runInWorker(job); } catch (error) {
			if (!(error instanceof WorkerUnavailable)) throw error;
			console.warn(`[pdf-render] worker unavailable, rendering on the main thread: ${error.message}`);
			return renderJob(job);
		}
	});
}
