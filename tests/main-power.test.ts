/** T24 desktop shell: powerMonitor events push the bridge, persist the file
 *  and update the snapshot. Drives the real main.cjs in the shared VM fixture —
 *  no OS, window, server or updater operation runs. */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import { createElectronFixture as fixture } from "./helpers/electron-vm-fixture.ts";

const POWER_SUFFIX = path.join("data", "power-state.json");

function lastPower(f: ReturnType<typeof fixture>): { state: string; at: string } {
	const write = f.powerWrites.at(-1);
	assert.ok(write, "a power-state.json write happened");
	assert.ok(write.file.endsWith(POWER_SUFFIX), `unexpected power file: ${write.file}`);
	return JSON.parse(write.text) as { state: string; at: string };
}

describe("T24 desktop power wiring", () => {
	it("on-battery pushes to every window and writes {state:'battery'}; on-ac restores power", async () => {
		const f = fixture();
		await f.start();
		const first = f.windows[0]!;
		const second = f.window();
		assert.equal(lastPower(f).state, "power", "boot persists the default snapshot");

		f.powerMonitor.emit("on-battery");

		for (const win of [first, second]) {
			assert.ok(win.webContents.messages.some(m => m.channel === "lh:power-state" && m.value === "battery"));
		}
		const battery = lastPower(f);
		assert.equal(battery.state, "battery");
		assert.equal(typeof battery.at, "string");
		assert.ok(!Number.isNaN(Date.parse(battery.at)), "at is an ISO timestamp");
		const get = f.handles.get("lh:power:get")!;
		assert.equal(get(f.event()), "battery");
		assert.ok(f.logLines.some(line => line.includes("power state: battery")), "changes are logged");

		// A late load also gets the current snapshot, not a stale default.
		first.webContents.messages.length = 0;
		first.webContents.emit("did-finish-load");
		assert.ok(first.webContents.messages.some(m => m.channel === "lh:power-state" && m.value === "battery"));

		first.webContents.messages.length = 0;
		second.webContents.messages.length = 0;
		f.powerMonitor.emit("on-ac");

		for (const win of [first, second]) {
			assert.ok(win.webContents.messages.some(m => m.channel === "lh:power-state" && m.value === "power"));
		}
		assert.equal(lastPower(f).state, "power");
		assert.equal(get(f.event()), "power");
	});

	it("seeds the snapshot from isOnBatteryPower() at boot", async () => {
		const f = fixture();
		f.powerMonitor.onBattery = true;
		await f.start();
		assert.equal(f.handles.get("lh:power:get")!(f.event()), "battery");
		assert.equal(lastPower(f).state, "battery");
	});

	it("boots without throwing when powerMonitor is unavailable", async () => {
		const f = fixture({ powerMonitorMissing: true });
		await assert.doesNotReject(f.start());
		assert.equal(f.handles.get("lh:power:get")!(f.event()), "power");
		assert.equal(lastPower(f).state, "power");
	});
});
