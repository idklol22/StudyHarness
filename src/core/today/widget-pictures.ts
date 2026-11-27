/**
 * T118 — pure helpers for the picture tiles served from `<data>/widgets/`.
 * Browser-safe: names, ids, aspect-ratio sizing, MIME and labels only. No fs.
 */

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"] as const;

const CONTROL_OR_INVALID = /[\u0000-\u001f\u007f]/;
const SAFE_NAME = /^[^\\/]+\.?[^\\/]*$/;
const MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

/**
 * Percent-encoded separators/dot-dot must never smuggle traversal past the
 * flat-name check. A stray literal '%' with no valid escape is harmless: return
 * the name unchanged so real files such as `100%.png` stay usable. Only a name
 * whose decoded form differs (an encoded separator/dot-dot) is refused.
 */
function decodeURIComponentSafe(name: string): string | null {
	if (!name.includes("%")) return name;
	try { return decodeURIComponent(name); }
	catch { return name; }
}

/** Extension match is case-insensitive and only looks at the final suffix. */
export function isImageName(name: string): boolean {
	if (typeof name !== "string" || !name) return false;
	if (CONTROL_OR_INVALID.test(name)) return false;
	// An image name is one basename: no separators, no nested path.
	if (name.includes("/") || name.includes("\\")) return false;
	const decoded = decodeURIComponentSafe(name);
	if (decoded === null || decoded !== name) return false;
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) return false;
	const ext = name.slice(dot + 1).toLowerCase();
	return (IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

/** One flat, traversal-free filename with an image extension. */
export function isSafePictureName(name: string): boolean {
	if (typeof name !== "string" || !SAFE_NAME.test(name)) return false;
	if (name === "." || name === "..") return false;
	if (name.includes("..")) return false;
	if (CONTROL_OR_INVALID.test(name)) return false;
	return isImageName(name);
}

export function pictureWidgetId(name: string): string {
	return "pic:" + name;
}

/** Null unless the id belongs to a picture; the returned name is NOT validated. */
export function nameFromPictureWidgetId(id: string): string | null {
	return typeof id === "string" && id.startsWith("pic:") ? id.slice(4) : null;
}

export function pictureSizeFromAspect(w: number, h: number): "sq" | "wide" {
	if (!Number.isFinite(w) || !Number.isFinite(h) || h <= 0 || w <= 0) return "sq";
	return w / h > 1.6 ? "wide" : "sq";
}

export function pictureMime(name: string): string | null {
	if (!isImageName(name)) return null;
	const dot = name.lastIndexOf(".");
	return MIME[name.slice(dot + 1).toLowerCase()] ?? null;
}

const MAX_LABEL = 26;

export function pictureLabel(name: string): string {
	const dot = name.lastIndexOf(".");
	const withoutExt = dot > 0 ? name.slice(0, dot) : name;
	const label = withoutExt.replace(/_/g, " ").replace(/\s+/g, " ").trim();
	return label.length > MAX_LABEL ? label.slice(0, MAX_LABEL) + "…" : label;
}
