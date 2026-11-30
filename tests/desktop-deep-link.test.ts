/** Regression gate for learnharness:// deep links (Electron/Tauri parity).
 *  The shell maps both documented forms onto the buffered, trusted
 *  lh:open-settings IPC rather than a second navigation or a blank window. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const deepLink = require("../electron/deep-link.cjs") as {
	SCHEME: string;
	parseDeepLink: (value: string) => { section: string } | null;
	urlsFromArgv: (argv: string[]) => string[];
	install: (options: { app: unknown; onDeepLink: (link: { section: string }) => void; register?: boolean; log?: (line: string) => void }) => { handle: (value: string) => { section: string } | null };
};

describe("learnharness:// deep links", () => {
	it("parses both documented forms and defaults to General", () => {
		assert.equal(deepLink.SCHEME, "learnharness");
		assert.deepEqual(deepLink.parseDeepLink("learnharness://settings/general"), { section: "general" });
		assert.deepEqual(deepLink.parseDeepLink("learnharness://settings/appearance"), { section: "appearance" });
		assert.deepEqual(deepLink.parseDeepLink("learnharness://open?section=models"), { section: "models" });
		assert.deepEqual(deepLink.parseDeepLink("learnharness://open"), { section: "general" });
	});

	it("refuses other schemes, credentials, hostile sections and malformed URLs", () => {
		for (const url of [
			"https://settings/general", "app://lh/settings", "learnharness://user@settings/general",
			"learnharness://settings/../../evil", "learnharness://settings/a b", "learnharness:x", "not a url",
		]) {
			assert.equal(deepLink.parseDeepLink(url), null, url);
		}
	});

	it("takes launch-time links out of second-instance argv only", () => {
		const argv = ["C:\\Program Files\\LearnHarness\\LearnHarness.exe", "learnharness://settings/general", "--remote-debugging-port=9333", "HTTPS://example.test"];
		assert.deepEqual(deepLink.urlsFromArgv(argv), ["learnharness://settings/general"]);
		assert.deepEqual(deepLink.urlsFromArgv(undefined as unknown as string[]), []);
	});

	it("registers the OS handler only when asked and routes open-url to the shell", () => {
		const registered: string[] = [];
		const seen: string[] = [];
		const app = Object.assign(new EventEmitter(), {
			setAsDefaultProtocolClient: (scheme: string) => registered.push(scheme),
		});
		const links = deepLink.install({ app, register: true, onDeepLink: ({ section }) => seen.push(section) });
		assert.deepEqual(registered, ["learnharness"]);
		let prevented = false;
		app.emit("open-url", { preventDefault() { prevented = true; } }, "learnharness://settings/appearance");
		assert.equal(prevented, true);
		assert.deepEqual(seen, ["appearance"]);
		assert.deepEqual(links.handle("learnharness://open?section=models"), { section: "models" });
		assert.deepEqual(seen, ["appearance", "models"]);
		assert.equal(links.handle("https://example.test"), null);
		assert.deepEqual(seen, ["appearance", "models"], "no other scheme reaches the renderer");
	});
});
