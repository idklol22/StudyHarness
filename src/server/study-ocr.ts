/**
 * Offline OCR for image-only PDF pages (scanned slides). Windows only: the built-in Windows.Media.Ocr engine through a
 * powershell.exe child process (WinRT, no download). Elsewhere, or on any failure, every function returns null/empty and
 * the caller keeps its previous behaviour. Free: no model tokens.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { realHeadless } from "../agent/subagents/headless.ts";
import { recordPages, SPARSE_PAGE_CHARS } from "../core/study/material-memory.ts";
import type { Material } from "../core/study/model.ts";
import { studyStore } from "../store/study.ts";
import type { WorkHandle } from "./study-activity.ts";
import { study } from "./study-runtime.ts";

const OCR_BATCH = 6;
const OCR_DPI = 150;

export type RunPowerShell = (script: string, args: string[]) => Promise<string>;

export const ocrOverride: { run?: RunPowerShell; platform?: string } = {};

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`" + String.raw`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw 'no OCR language installed' }
$out = @()
foreach ($a in $lhFiles) {
  $i = $a.IndexOf('|'); $page = [int]$a.Substring(0, $i); $file = $a.Substring($i + 1)
  $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
  $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
  $out += [pscustomobject]@{ page = $page; text = $res.Text }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

const defaultRun: RunPowerShell = (script, args) => new Promise((resolve, reject) => {
	// -Command - with the script on stdin cannot take positional args, so pass them as a trailing -Command wrapper.
	const wrapped = `$lhFiles = @(${args.map((a) => `'${a.replace(/'/g, "''")}'`).join(",")})\n${script}`;
	const encoded = Buffer.from(wrapped, "utf16le").toString("base64");
	execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }, (error, stdout) => {
		if (error) reject(error); else resolve(String(stdout));
	});
});

export function ocrSupported(): boolean {
	return (ocrOverride.platform ?? process.platform) === "win32";
}

/** Parse the script's JSON (a lone result may arrive as an object). Pure; returns [] on garbage. */
export function parseOcrOutput(stdout: string): Array<{ page: number; text: string }> {
	const start = stdout.search(/[[{]/);
	if (start < 0) return [];
	try {
		const parsed: unknown = JSON.parse(stdout.slice(start).trim());
		const rows = Array.isArray(parsed) ? parsed : [parsed];
		return rows.flatMap((r) => {
			const row = r as { page?: unknown; text?: unknown };
			return typeof row?.page === "number" ? [{ page: row.page, text: typeof row.text === "string" ? row.text.replace(/\r\n/g, "\n").trim() : "" }] : [];
		});
	} catch { return []; }
}

/** OCR a set of PNG files. Returns null when OCR is unavailable or the engine failed (caller falls back). */
export async function ocrFiles(files: ReadonlyArray<{ page: number; file: string }>): Promise<Array<{ page: number; text: string }> | null> {
	if (!ocrSupported() || !files.length) return null;
	try {
		const out = await (ocrOverride.run ?? defaultRun)(SCRIPT, files.map((f) => `${f.page}|${f.file}`));
		const rows = parseOcrOutput(out);
		return rows.length ? rows : null;
	} catch { return null; }
}

/** OCR every page of a scanned material that has no usable text; stored as the page text. Returns pages recovered. */
export async function ocrMaterial(m: Material, work: Pick<WorkHandle, "say">): Promise<number> {
	if (!ocrSupported() || m.kind === "text") return 0;
	const memory = studyStore.readMemory(m.sha256);
	const todo: number[] = [];
	for (let n = 1; n <= m.pageCount; n++) if ((memory.pages[n] ?? "").trim().length < SPARSE_PAGE_CHARS) todo.push(n);
	if (!todo.length) return 0;
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ocr-"));
	let done = 0;
	try {
		for (let i = 0; i < todo.length; i += OCR_BATCH) {
			const batch = todo.slice(i, i + OCR_BATCH);
			work.say(`Reading the text of pages ${batch[0]}–${batch.at(-1)} of ${m.pageCount} (offline OCR)…`);
			const rendered = await realHeadless.renderPdfPages(study.materialPath(m.sha256), batch, { dpi: OCR_DPI });
			const files = rendered.map((r) => { const file = path.join(dir, `p${r.page}.png`); fs.writeFileSync(file, r.png); return { page: r.page, file }; });
			const rows = await ocrFiles(files);
			if (!rows) { work.say("Offline OCR is not available here; using the page reader instead."); return done; }
			const fresh = studyStore.readMemory(m.sha256);
			const keep = rows.filter((r) => r.text.length > (fresh.pages[r.page] ?? "").trim().length);
			if (keep.length) studyStore.writeMemory(m.sha256, recordPages(fresh, keep.map((r) => ({ n: r.page, text: r.text }))));
			done += keep.length;
		}
		return done;
	} catch (error) {
		work.say(`Offline OCR stopped: ${error instanceof Error ? error.message : String(error)}`);
		return done;
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
