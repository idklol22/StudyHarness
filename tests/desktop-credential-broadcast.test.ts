/** Credential-hub notifications are best-effort. A window closing between
 *  enumeration and send must not fail an already-durable write, abort the
 *  serializer, or stop the remaining windows from being notified. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElectronFixture } from "./helpers/electron-vm-fixture.ts";

function fixture() {
	const f = createElectronFixture({ stubCredentialHubs: true });
	// The credential hubs only exist in the packaged branch of boot.
	f.run("delete process.env.LH_DEV_URL");
	return f;
}

describe("credential-change broadcasts in the shell", () => {
	it("ChatGPT state changes still reach the other windows when one is destroyed", async () => {
		const f = fixture();
		await f.start();
		const dying = f.windows[0]!;
		dying.webContents.fails = true; // destroyed between enumeration and send
		const alive = f.window();
		assert.doesNotThrow(() => f.change("chatgpt")({ channel: "lh:chatgpt", kind: "state" }),
			"notify cannot throw into the credential chain");
		assert.ok(alive.webContents.messages.some((message) => message.channel === "lh:chatgpt:changed"),
			"the surviving window is still notified");
	});

	it("subscription state changes still reach the other windows when one is destroyed", async () => {
		const f = fixture();
		await f.start();
		const dying = f.windows[0]!;
		dying.webContents.fails = true;
		const alive = f.window();
		assert.doesNotThrow(() => f.change("subscriptions")({}));
		assert.ok(alive.webContents.messages.some((message) => message.channel === "lh:subscriptions:changed"),
			"the surviving window is still notified");
	});
});
