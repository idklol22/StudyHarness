/** Resolve a request to a file in out/: exact assets first, then CA's
 * prerendered-HTML rewrite for real app URLs. Shared by verification + e2e. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { exportedHtmlFor, rewriteRscPayload, rscExportFor } from "../src/static-routes.ts";

const clean = (value: string) => normalize(value).replace(/^(\.\.[\\/])+/, "").replace(/^[\\/]+/, "");

export function staticFileFor(outDir: string, pathname: string): string {
	const direct = join(outDir, clean(pathname));
	if (existsSync(direct) && statSync(direct).isFile()) return direct;
	return join(outDir, clean(exportedHtmlFor(pathname)));
}

/** CA's RSC half of the same contract: the exported flight payload, with the
 *  build-time `_` params replaced by the real ids in the requested URL. */
export function staticRscPayloadFor(outDir: string, pathname: string): string | null {
	const { file, pathname: pagePathname } = rscExportFor(pathname);
	const resolved = join(outDir, clean(file));
	if (!existsSync(resolved) || !statSync(resolved).isFile()) return null;
	return rewriteRscPayload(readFileSync(resolved, "utf8"), pagePathname);
}
