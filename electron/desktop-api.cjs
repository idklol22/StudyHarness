"use strict";

const HEADER = "x-learnharness-desktop";
const { isSameOrigin, isAppOrigin } = require("./app-origin.cjs");

/** Called for EVERY outgoing request, so redirects cannot carry the secret
 * to another origin. Never expose this function or its secret to preload. */
function desktopAPIHeaders(details, origin, secret, windows) {
	const headers = { ...details.requestHeaders };
	for (const name of Object.keys(headers)) if (name.toLowerCase() === HEADER) delete headers[name];
	if (!secret) return headers;
	try {
		const target = new URL(details.url);
		if (!isSameOrigin(target, origin) || target.username || target.password || !(target.pathname === "/api" || target.pathname.startsWith("/api/"))) return headers;
		const win = windows.find((candidate) => !candidate.isDestroyed() && candidate.webContents.id === details.webContentsId);
		if (!win || win.webContents.isDestroyed()) return headers;
		const contents = win.webContents;
		if (details.webContents && details.webContents !== contents) return headers;
		if (!details.frame || details.frame !== contents.mainFrame) return headers;
		if (!isSameOrigin(contents.mainFrame.url, origin)) return headers;
		// Chromium reports `Origin: null` for requests from an opaque app://
		// frame. That is trusted only for the app scheme, and only after the
		// main-frame + owned-window checks above have passed.
		const initiator = details.initiatorOrigin;
		if (initiator !== undefined) {
			if (initiator === "null") { if (!isAppOrigin(origin)) return headers; }
			else if (!isSameOrigin(initiator, origin)) return headers;
		}
		headers[HEADER] = secret;
	} catch { /* Missing/destroyed/navigated frames fail closed. */ }
	return headers;
}
module.exports = { desktopAPIHeaders, HEADER };
