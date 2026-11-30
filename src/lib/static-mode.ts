/**
 * 01-T169 — the static-export flag, shared by the Next config, the layout's
 * pre-paint theme script and the client redirect seam. No server-only imports
 * live here so app page/layout files may use it under the static guard.
 */
export const isStaticExport = process.env.LH_STATIC_EXPORT === "1";
