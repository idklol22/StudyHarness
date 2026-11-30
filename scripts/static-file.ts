/** Resolve a request to a file in out/: exact assets first, then CA's
 * prerendered-HTML rewrite for real app URLs. Shared by verification + e2e. */
import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { exportedHtmlFor } from "../src/static-routes.ts";

const clean = (value: string) => normalize(value).replace(/^(\.\.[\\/])+/, "").replace(/^[\\/]+/, "");

export function staticFileFor(outDir: string, pathname: string): string {
	const direct = join(outDir, clean(pathname));
	if (existsSync(direct) && statSync(direct).isFile()) return direct;
	return join(outDir, clean(exportedHtmlFor(pathname)));
}
