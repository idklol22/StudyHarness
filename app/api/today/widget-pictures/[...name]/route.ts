/** GET /api/today/widget-pictures/<name> — one image/GIF from <data>/widgets. */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { PATHS } from "@/config";
import { isSafePictureName, pictureMime } from "@/src/core/today/widget-pictures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_FOUND = (): Response => Response.json({ error: "Unknown picture." }, { status: 404 });

const widgetDir = (): string => path.join(/* turbopackIgnore: true */ PATHS.data, "widgets");

/** Mirror src/agent/tools/file-access.ts isWithin: a real path must stay inside its real root. */
function isWithin(child: string, root: string): boolean {
	const rel = path.relative(root, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Next hands catch-all segments already URL-decoded. Accept the documented
 * `string[]` shape, but tolerate a bare string so a direct handler call with a
 * single segment behaves identically.
 */
function segmentsOf(params: { name: string[] | string }): string[] {
	if (Array.isArray(params.name)) return params.name;
	return typeof params.name === "string" ? [params.name] : [];
}

export async function GET(_request: Request, { params }: { params: Promise<{ name: string[] }> }): Promise<Response> {
	const { name: segments } = await params as { name: string[] | string };
	// Catch-all keeps names with spaces; exactly one flat, safe segment is served.
	const parts = segmentsOf({ name: segments });
	const name = parts.length === 1 ? (parts[0] ?? "") : "";
	if (!isSafePictureName(name)) return NOT_FOUND();
	const mime = pictureMime(name);
	if (!mime) return NOT_FOUND();

	const dir = widgetDir();
	const file = path.join(/* turbopackIgnore: true */ dir, name);
	let real: string;
	let realDir: string;
	try {
		real = fs.realpathSync.native(/* turbopackIgnore: true */ file);
		realDir = fs.realpathSync.native(/* turbopackIgnore: true */ dir);
	} catch {
		return NOT_FOUND();
	}
	if (!isWithin(real, realDir)) return NOT_FOUND();
	try {
		if (!fs.statSync(/* turbopackIgnore: true */ real).isFile()) return NOT_FOUND();
		const stream = Readable.toWeb(fs.createReadStream(/* turbopackIgnore: true */ real)) as unknown as ReadableStream<Uint8Array>;
		return new Response(stream, {
			headers: {
				"Content-Type": mime,
				"Cache-Control": "private, max-age=3600",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch {
		return NOT_FOUND();
	}
}
