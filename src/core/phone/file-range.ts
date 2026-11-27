/**
 * T133 — pure HTTP `Range: bytes=…` parsing for the subject-scoped served-file
 * route. No IO: the caller does the filesystem read, this only decides which
 * byte window to hand back.
 *
 *   null      → no Range header, serve the whole file (200)
 *   {s,e}     → an inclusive, in-bounds window (206, Content-Range bytes s-e/size)
 *   "invalid" → malformed or unsatisfiable (416, Content-Range bytes star/size)
 */
export type ByteRange = { start: number; end: number };
export type ParsedByteRange = ByteRange | null | "invalid";

const RANGE = /^bytes=(\d*)-(\d*)$/;

/** Parse one single byte range. Multi-range headers are deliberately invalid. */
export function parseByteRange(header: string | null, size: number): ParsedByteRange {
	if (header === null || header === undefined || header === "") return null;
	if (!Number.isFinite(size) || size <= 0) return "invalid";
	const match = RANGE.exec(String(header).trim());
	if (!match) return "invalid";
	const [, first, last] = match;
	if (first === "" && last === "") return "invalid";
	if (first === "") {
		// Suffix: the final N bytes. N = 0 has no bytes to serve.
		const suffix = Number(last);
		if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
		return { start: Math.max(0, size - suffix), end: size - 1 };
	}
	const start = Number(first);
	if (!Number.isSafeInteger(start) || start >= size) return "invalid";
	const end = last === "" ? size - 1 : Number(last);
	if (!Number.isSafeInteger(end) || end < start) return "invalid";
	return { start, end: Math.min(end, size - 1) };
}
