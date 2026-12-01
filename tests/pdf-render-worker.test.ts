/** Page rasterization runs in a worker thread: the backend's event loop keeps ticking, errors propagate, startup failures fall back. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { pdfRenderOverride, renderPageImages } from "../src/server/pdf-render.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-render-worker-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const fixture = path.resolve("tests/fixtures/sample-3page.pdf");

/** A one-page PDF with thousands of large curved fills: seconds-class canvas work. */
function heavyPdf(shapes: number): string {
	const ops: string[] = [];
	for (let i = 0; i < shapes; i++) ops.push(`${(i % 7) / 7} ${(i % 5) / 5} ${(i % 3) / 3} rg ${i % 90} ${i % 130} m 600 ${i % 800} 300 842 ${i % 500} 700 c 20 400 500 20 ${i % 90} ${i % 130} c f`);
	const stream = ops.join("\n");
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>",
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
	];
	let body = "%PDF-1.4\n";
	const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
	const xref = body.length;
	body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	const file = path.join(dir, `heavy-${shapes}.pdf`);
	fs.writeFileSync(file, body);
	return file;
}

/** Run a job while a 10 ms interval records the longest stall of this thread. */
async function measure<T>(job: () => Promise<T>) {
	let last = performance.now(), maxGap = 0;
	const tick = () => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; };
	const timer = setInterval(tick, 10);
	const started = performance.now();
	try { const value = await job(); tick(); return { value, maxGap, total: performance.now() - started }; } finally { clearInterval(timer); }
}

async function withWorker<T>(workerPath: string, job: () => Promise<T>): Promise<T> {
	pdfRenderOverride.workerPath = workerPath;
	try { return await job(); } finally { pdfRenderOverride.workerPath = undefined; }
}

describe("PDF render worker", () => {
	it("keeps the main event loop responsive during a heavy render", async (t) => {
		const file = heavyPdf(3000);
		const warn = t.mock.method(console, "warn");
		const { value, maxGap, total } = await measure(() => renderPageImages(file, [1], { dpi: 150, format: "png" }));
		t.diagnostic(`render ${Math.round(total)} ms, longest main-thread stall ${Math.round(maxGap)} ms`);
		assert.equal(warn.mock.callCount(), 0, "rendered in the worker, not the fallback");
		assert.equal(value[0]?.page, 1);
		assert.equal(Buffer.from(value[0]!.bytes).subarray(1, 4).toString(), "PNG");
		assert.ok(total > 500, `render too light to prove anything: ${total} ms`);
		assert.ok(maxGap < Math.min(300, total / 3), `main thread stalled ${maxGap} ms of ${total} ms`);
	});

	it("skips out-of-range pages and queues more jobs than worker slots", async () => {
		const results = await Promise.all([1, 2, 3, 99].map((n) => renderPageImages(fixture, [n], { dpi: 60, format: "jpeg" })));
		assert.deepEqual(results.map((r) => r.map((p) => p.page)), [[1], [2], [3], []]);
	});

	it("propagates render errors without retrying on the main thread", async (t) => {
		const bad = path.join(dir, "bad.pdf");
		fs.writeFileSync(bad, "not a pdf");
		const warn = t.mock.method(console, "warn");
		await assert.rejects(renderPageImages(bad, [1], { dpi: 60, format: "png" }), /Invalid PDF/i);
		await assert.rejects(renderPageImages(path.join(dir, "none.pdf"), [1], { dpi: 60, format: "png" }), /ENOENT/);
		assert.equal(warn.mock.callCount(), 0);
	});

	it("falls back to the main thread when the worker cannot start", async (t) => {
		const broken = path.join(dir, "broken.mjs");
		fs.writeFileSync(broken, "throw new Error('boom at load');\n");
		const warn = t.mock.method(console, "warn", () => {});
		for (const file of [path.join(dir, "missing.mjs"), broken]) {
			const pages = await withWorker(file, () => renderPageImages(fixture, [1], { dpi: 60, format: "png" }));
			assert.equal(pages[0]?.page, 1);
		}
		assert.equal(warn.mock.callCount(), 2);
	});
});
