"use strict";

/**
 * The "never a loading state" gate used by the packaged desktop e2e.
 *
 * These functions are deliberately dependency-free and self-contained: the
 * same source runs in Node regression tests and is injected into every app://
 * document before navigation via puppeteer's evaluateOnNewDocument. The page
 * watcher combines a MutationObserver with an innerText poll, so a plain
 * `<p>Loading settings…</p>` is caught just as reliably as a spinner with a
 * data-testid.
 */

/** Pure detector over DOM-like entries: `{ text, visible, marked, label }`. */
function loadingStateFindings(entries) {
	const found = [];
	for (const entry of entries) {
		if (!entry || entry.visible === false) continue;
		const text = String(entry.text ?? "").trim();
		const markedText = /loading|skeleton|spinner/i.test(String(entry.marker ?? entry.label ?? ""));
		const textMatch = /^(loading|preparing|fetching)\b/i.test(text);
		if (!(textMatch || (entry.marked && markedText))) continue;
		const label = String(entry.label ?? text);
		if (!found.includes(label)) found.push(label);
	}
	return found;
}

/** Browser-side collector. Self-contained so its toString() can be injected. */
function collectVisibleLoadingEntries(document, view) {
	const visible = (element) => {
		if (!element || element.nodeType !== 1) return false;
		const style = view.getComputedStyle(element);
		if (!style || style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
		const rect = element.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0;
	};
	const entries = [];
	const marked = document.querySelectorAll('[data-testid*="loading" i], [data-testid*="skeleton" i], [data-testid="braille-spinner"], .animate-pulse, [role="status"]');
	for (const element of marked) {
		const text = ((element.innerText ?? element.textContent) || "").trim();
		const testid = element.getAttribute("data-testid") || "";
		const className = typeof element.className === "string" ? element.className : "";
		entries.push({
			label: `${testid || className || "role=status"}: ${text}`.slice(0, 200),
			marker: `${testid} ${className}`,
			text,
			visible: visible(element),
			marked: true,
		});
	}
	// Plain-text states ("Loading subjects…", "Loading settings…") carry no
	// markers in older DOMs: walk visible text nodes as well.
	const root = document.body || document.documentElement;
	if (root && document.createTreeWalker && typeof NodeFilter !== "undefined") {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const seen = new Set();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = (node.nodeValue || "").trim();
			if (!/^(loading|preparing|fetching)\b/i.test(text)) continue;
			const parent = node.parentElement;
			if (!parent || seen.has(parent) || !visible(parent)) continue;
			seen.add(parent);
			entries.push({ label: `text: ${text}`.slice(0, 200), marker: "", text, visible: true, marked: false });
		}
	}
	return entries;
}

/** Browser-side watcher: installed at document-start and on each navigation. */
function installLoadingWatcher() {
	if (window.__lhLoadingWatcherReady) return;
	window.__lhLoadingWatcherReady = true;
	const state = { findings: [] };
	window.__lhLoadingWatch = state;
	const check = () => {
		try {
			for (const finding of window.__lhLoadingCheck()) {
				if (!state.findings.includes(finding)) state.findings.push(finding);
			}
		} catch { /* document torn down mid-navigation */ }
	};
	const observer = new MutationObserver(check);
	const attach = () => {
		observer.observe(document.documentElement || document, {
			subtree: true, childList: true, characterData: true, attributes: true,
		});
		check();
	};
	if (document.documentElement) attach();
	else document.addEventListener("readystatechange", attach, { once: true });
	document.addEventListener("DOMContentLoaded", check, { once: true });
	window.addEventListener("load", check, { once: true });
	// Cover text that changes without a mutation we notice, and late dialogs.
	setInterval(check, 40);
}

/** Source evaluated in the page (now and before every subsequent navigation). */
function watcherSource() {
	return [
		loadingStateFindings.toString(),
		collectVisibleLoadingEntries.toString(),
		installLoadingWatcher.toString(),
		"window.__lhLoadingCheck = function () { return loadingStateFindings(collectVisibleLoadingEntries(document, { getComputedStyle: function (element) { return window.getComputedStyle(element); } })); };",
		"installLoadingWatcher();",
	].join("\n");
}

module.exports = { loadingStateFindings, collectVisibleLoadingEntries, installLoadingWatcher, watcherSource };
