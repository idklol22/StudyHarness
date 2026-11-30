"use strict";

/**
 * The single app-origin matcher shared by the main process and the in-process
 * backend. WHATWG URL reports `origin === "null"` for non-special schemes, so
 * `app://lh` can never be compared through `new URL(...).origin`. Every trust
 * boundary therefore compares scheme + host (+ absence of credentials) here.
 */
const APP_ORIGIN = "app://lh";

function parse(value) {
	try { return value instanceof URL ? value : new URL(String(value)); }
	catch { return null; }
}

/** True when a candidate URL (or URL string) is at the same scheme+host origin. */
function isSameOrigin(candidate, origin) {
	const a = parse(candidate), b = parse(origin);
	if (!a || !b) return false;
	return a.protocol === b.protocol && a.host === b.host
		&& !a.username && !a.password && !b.username && !b.password;
}

/** True when a URL (or URL string) is the app's own `app://lh` origin. */
function isAppOrigin(url, appOrigin = APP_ORIGIN) {
	const expected = parse(appOrigin);
	if (!expected || expected.username || expected.password) return false;
	const candidate = parse(url);
	return !!candidate && isSameOrigin(candidate, expected);
}

module.exports = { APP_ORIGIN, isSameOrigin, isAppOrigin, parse };
