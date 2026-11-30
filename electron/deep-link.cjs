"use strict";

/**
 * learnharness:// deep links (Electron side of the Tauri parity contract).
 *
 * The only deep link the shell understands today is Settings, matching
 * src-tauri/src/deep_link.rs: `learnharness://settings/general` and
 * `learnharness://open?section=general`. The section travels over the same
 * buffered `lh:open-settings` channel the menu uses, so a link arriving before
 * React subscribes is not lost. Parsing is pure so tests can pin it without
 * booting Electron; install() only touches APIs that exist on the real app.
 */

const SCHEME = "learnharness";

/** Parse one URL → { section } or null. Unknown schemes and hostile section
 *  names are refused; the section is just a UI key, never a path or IPC code. */
function parseDeepLink(value) {
	if (typeof value !== "string" || !/^learnharness:\/\//i.test(value) || /\s|\.\.|[?#]*\\/.test(value)) return null;
	let url;
	try { url = new URL(value); }
	catch { return null; }
	if (url.protocol.toLowerCase() !== `${SCHEME}:` || url.username || url.password) return null;
	const query = url.searchParams.get("section");
	let section = query;
	if (!section && url.hostname.toLowerCase() === "settings") {
		section = url.pathname.split("/").filter(Boolean)[0];
	}
	if (!section) section = "general";
	if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(section)) return null;
	return { section };
}

/** Windows/Linux deliver a launch-time link in argv (second-instance event). */
function urlsFromArgv(argv) {
	return (Array.isArray(argv) ? argv : []).filter((value) => typeof value === "string" && /^learnharness:\/\//i.test(value));
}

/** Register the OS handler (packaged only) and listen for macOS open-url.
 *  onDeepLink receives the parsed { section }; Windows argv is handled by main's
 *  second-instance event with the same handle() below. */
function install({ app, onDeepLink, register = false, log = () => {} }) {
	const handle = (value) => {
		const link = parseDeepLink(value);
		if (link) onDeepLink(link);
		return link;
	};
	if (!app || typeof app.on !== "function") return { handle };
	if (register && typeof app.setAsDefaultProtocolClient === "function") {
		try { app.setAsDefaultProtocolClient(SCHEME); }
		catch (error) { log(`deep-link registration failed: ${error?.message ?? error}`); }
	}
	app.on("open-url", (event, url) => {
		try { event?.preventDefault?.(); } catch { /* no event in a test double */ }
		handle(url);
	});
	return { handle };
}

module.exports = { SCHEME, parseDeepLink, urlsFromArgv, install };
