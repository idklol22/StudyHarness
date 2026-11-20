/** Native login-item IPC with a fake Electron app/filesystem (no OS login
 * item is read or written, no server, window, timer or updater download). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElectronFixture as fixture } from "./helpers/electron-vm-fixture.ts";

describe("native Open at login IPC", () => {
	it("get reads the native state without writing, and boot never mutates it", async () => {
		const f = fixture(); await f.start();
		const event = f.event();
		assert.deepEqual(f.loginCalls, []);
		assert.ok(!f.logLines.some(line => line.includes("login item:")));
		f.native(true); assert.equal(f.get(event), true);
		f.native(false); assert.equal(f.get(event), false);
		assert.deepEqual(f.loginCalls, []);
		assert.deepEqual(f.writes, []);
	});

	it("set(true)/set(false) call native once with exactly {openAtLogin}, log, and return the read-back value", async () => {
		const f = fixture(); await f.start();
		const event = f.event();
		assert.equal(f.set(event, true), true);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }]);
		assert.ok(f.logLines.some(line => line.includes("login item: on")));
		assert.equal(f.set(event, false), false);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }, { openAtLogin: false }]);
		assert.ok(f.logLines.some(line => line.includes("login item: off")));
		assert.deepEqual(f.writes, []);
	});

	it("set returns the value read back from the OS, not the argument echoed", async () => {
		const f = fixture(); await f.start();
		f.noMirror(); f.native(false);
		assert.equal(f.set(f.event(), true), false);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }]);
	});

	for (const value of [undefined, null, "true", 1, {}, ["yes"]]) {
		it(`a non-boolean (${JSON.stringify(value)}) is rejected with no native call`, async () => {
			const f = fixture(); await f.start();
			assert.throws(() => f.set(f.event(), value), /Invalid login-item setting\./);
			assert.deepEqual(f.loginCalls, []);
		});
	}

	it("untrusted senders throw on both handlers and never touch the native login item", async () => {
		const f = fixture(); await f.start();
		const sender = f.windows[0]!.webContents;
		for (const bad of [
			{ sender: {}, senderFrame: sender.mainFrame },
			{ sender, senderFrame: { url: sender.mainFrame.url } },
		]) {
			assert.throws(() => f.get(bad), /Untrusted/);
			assert.throws(() => f.set(bad, true), /Untrusted/);
		}
		const event = f.event();
		sender.mainFrame.url = "https://untrusted.invalid/";
		assert.throws(() => f.get(event), /Untrusted/);
		assert.throws(() => f.set(event, true), /Untrusted/);
		assert.deepEqual(f.loginCalls, []);
	});

	it("on Linux get returns false and set is a no-op returning false, writing nothing", async () => {
		const f = fixture({ platform: "linux" }); await f.start();
		f.native(true);
		assert.equal(f.get(f.event()), false);
		assert.equal(f.set(f.event(), true), false);
		assert.deepEqual(f.loginCalls, []);
		assert.deepEqual(f.writes, []);
		assert.ok(!f.logLines.some(line => line.includes("login item:")));
	});
});
