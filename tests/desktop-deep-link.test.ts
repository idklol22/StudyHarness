/** Regression gate for learnharness:// deep links (Electron/Tauri parity).
 *  The shell maps both documented forms onto the buffered, trusted
 *  lh:open-settings IPC rather than a second navigation or a blank window. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { createElectronFixture } from "./helpers/electron-vm-fixture.ts";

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

describe("shell deep-link lifecycle", () => {
	it("listens for open-url before app-ready, so a cold-launch link is buffered and delivered", async () => {
		const f = createElectronFixture();
		// main.cjs must attach the macOS listener at module load: Electron only
		// delivers a launch-time open-url to listeners registered before ready.
		assert.equal(f.app.listenerCount("open-url"), 1, "open-url is registered before main()/whenReady");
		f.app.emit("open-url", { preventDefault() {} }, "learnharness://settings/appearance");
		assert.deepEqual(Array.from(f.run("pendingDeepLinks.slice()") as string[]), ["appearance"]);
		await f.start();
		f.windows[0]!.webContents.emit("did-finish-load");
		assert.ok(f.windows[0]!.webContents.messages.some((message) =>
			message.channel === "lh:open-settings" && message.value === "appearance"), "the first-launch link reaches the renderer");
	});

	it("delivers a section queued with no window when a window later appears", async () => {
		const f = createElectronFixture();
		await f.start();
		f.windows.length = 0;
		f.run("reopenWindow = () => null");
		f.run('openSettingsSection("appearance")');
		assert.deepEqual(Array.from(f.run("pendingDeepLinks.slice()") as string[]), ["appearance"], "the link waits for a usable window");
		f.run("reopenWindow = () => { const w = createWindow('http://127.0.0.1:9000/'); loadAppWindow(w, 'http://127.0.0.1:9000/'); return w; }");
		f.app.emit("activate");
		f.windows[0]!.webContents.emit("did-finish-load");
		assert.deepEqual(Array.from(f.run("pendingDeepLinks.slice()") as string[]), [], "the queue is drained, not stranded");
		assert.ok(f.windows[0]!.webContents.messages.some((message) =>
			message.channel === "lh:open-settings" && message.value === "appearance"));
	});
});
