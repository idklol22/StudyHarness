/**
 * Scanned (image-only) PDFs: the page renders in plain Node without "Path2D"/"document" errors, and the offline OCR
 * adapter parses PowerShell output and falls back cleanly when OCR is unavailable.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { realHeadless } from "../src/agent/subagents/headless.ts";
import { ocrFiles, ocrOverride, parseOcrOutput } from "../src/server/study-ocr.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** One-page PDF whose only content is a raw 8x8 RGB image XObject (no text layer). */
function imageOnlyPdf(): Buffer {
	const w = 8, h = 8;
	const rgb = Buffer.alloc(w * h * 3);
	for (let i = 0; i < w * h; i++) { rgb[i * 3] = (i % w) * 30; rgb[i * 3 + 1] = 120; rgb[i * 3 + 2] = 200; }
	const content = "q 200 0 0 200 0 0 cm /Im0 Do Q\n";
	const objs: Array<string | Buffer> = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
		`<< /Length ${content.length} >>\nstream\n${content}endstream`,
		Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.length} >>\nstream\n`), rgb, Buffer.from("\nendstream")]),
	];
	const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
	const offsets: number[] = [];
	let len = parts[0]!.length;
	objs.forEach((o, i) => {
		offsets.push(len);
		const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o), Buffer.from("\nendobj\n")]);
		parts.push(b); len += b.length;
	});
	const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
	parts.push(Buffer.from(xref));
	return Buffer.concat(parts);
}

describe("scanned PDF render", () => {
	it("renders an image-only page in plain Node", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-scan-"));
		try {
			const file = path.join(dir, "scan.pdf");
			fs.writeFileSync(file, imageOnlyPdf());
			const [page] = await realHeadless.renderPdfPages(file, [1], { dpi: 72 });
			assert.ok(page && page.png.length > 100);
			assert.equal(page.png.subarray(1, 4).toString("ascii"), "PNG");
		} finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});
});

describe("offline OCR adapter", () => {
	it("parses PowerShell JSON output (array or single object, with noise before it)", () => {
		assert.deepEqual(parseOcrOutput('[{"page":1,"text":"Hello\\r\\nworld"},{"page":2,"text":""}]'), [{ page: 1, text: "Hello\nworld" }, { page: 2, text: "" }]);
		assert.deepEqual(parseOcrOutput('WARNING x\n{"page":3,"text":"solo"}'), [{ page: 3, text: "solo" }]);
		assert.deepEqual(parseOcrOutput("not json"), []);
	});
	it("returns recognised text through the mocked process", async () => {
		ocrOverride.platform = "win32";
		ocrOverride.run = async (_s, args) => JSON.stringify(args.map((a) => ({ page: Number(a.split("|")[0]), text: "slide text" })));
		try { assert.deepEqual(await ocrFiles([{ page: 4, file: "x.png" }]), [{ page: 4, text: "slide text" }]); }
		finally { ocrOverride.run = undefined; ocrOverride.platform = undefined; }
	});
	it("falls back (null) when unavailable, failing, or off Windows", async () => {
		ocrOverride.platform = "win32";
		ocrOverride.run = async () => { throw new Error("powershell missing"); };
		try { assert.equal(await ocrFiles([{ page: 1, file: "x.png" }]), null); } finally { ocrOverride.run = undefined; }
		ocrOverride.platform = "linux";
		ocrOverride.run = async () => { throw new Error("must not run"); };
		try { assert.equal(await ocrFiles([{ page: 1, file: "x.png" }]), null); } finally { ocrOverride.run = undefined; ocrOverride.platform = undefined; }
	});
});
