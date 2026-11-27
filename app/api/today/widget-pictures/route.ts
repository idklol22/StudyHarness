/** GET /api/today/widget-pictures — the image/GIF names in <data>/widgets. */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "@/config";
import { isImageName } from "@/src/core/today/widget-pictures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WIDGETS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "widgets");

export async function GET() {
	try {
		const entries = await fs.promises.readdir(WIDGETS_DIR, { withFileTypes: true });
		const pictures = entries
			.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && isImageName(entry.name))
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b));
		return Response.json({ pictures });
	} catch {
		// An absent or unreadable folder is simply an empty rail, never an error.
		return Response.json({ pictures: [] });
	}
}
