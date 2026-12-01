/** T24: the daily scheduler reads the power signal and defers on battery.
 *  Pure seams only — a temp power file + the graph-update `depsFor` fixture.
 *  No model calls, and the real 24h stamp file is cleaned around each case. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { LhMessage } from "../src/core/native-messages.ts";
import type { GraphUpdateDeps } from "../src/server/graph-update.ts";
import { LAST_UPDATE_FILE, readLastGraphUpdate, readPowerState, runDailyGraphUpdate } from "../src/server/graph-update-scheduler.ts";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const prose = (id: string): LhMessage => ({ id, role: "assistant", content: [{ type: "text", text: "A long enough teacher explanation to cover." }], timestamp: NOW }) as never;

function depsFor(): GraphUpdateDeps & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		chatStore: {
			listChats: () => [{ id: "c1" }] as never,
			getChat: (id: string) => ({ id, kind: "teach", messages: [prose(`${id}-m1`)] }) as never,
		},
		graphStore: { readCoverage: () => [] },
		chunkTokens: 4096,
		extraction: {
			runExtraction: (id: string) => { calls.push(id); return Promise.resolve({ nodes: 1, chains: 0 }); },
		},
	};
}

function writePowerFile(dir: string, body: unknown): string {
	const file = path.join(dir, "power-state.json");
	fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
	return file;
}

beforeEach(() => fs.rmSync(LAST_UPDATE_FILE, { force: true }));
afterEach(() => fs.rmSync(LAST_UPDATE_FILE, { force: true }));

describe("readPowerState", () => {
	it("accepts only the two known state strings", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-power-state-"));
		try {
			const file = path.join(dir, "power-state.json");
			assert.equal(readPowerState(file), null, "missing file is unknown");
			fs.writeFileSync(file, JSON.stringify({ state: "battery", at: new Date(NOW).toISOString() }));
			assert.equal(readPowerState(file), "battery");
			fs.writeFileSync(file, JSON.stringify({ state: "power", at: new Date(NOW).toISOString() }));
			assert.equal(readPowerState(file), "power");
			fs.writeFileSync(file, "{nope");
			assert.equal(readPowerState(file), null, "corrupt JSON is unknown");
			fs.writeFileSync(file, JSON.stringify({ state: "low" }));
			assert.equal(readPowerState(file), null, "foreign value is unknown");
			fs.writeFileSync(file, JSON.stringify({ state: 1 }));
			assert.equal(readPowerState(file), null, "wrong type is unknown");
			fs.writeFileSync(file, JSON.stringify(["battery"]));
			assert.equal(readPowerState(file), null, "wrong shape is unknown");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("runDailyGraphUpdate power deferral", () => {
	it("a battery file defers before the pass: no extraction, no stamp", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-power-state-"));
		try {
			const powerFile = writePowerFile(dir, { state: "battery", at: new Date(NOW).toISOString() });
			const deps = depsFor();
			assert.equal(await runDailyGraphUpdate(NOW, { powerFile, deps, graph: { enabled: true, updateMode: "daily" } }), null);
			assert.deepEqual(deps.calls, [], "updateGraphNow was not called");
			assert.equal(fs.existsSync(LAST_UPDATE_FILE), false, "no stamp means the next hourly tick retries");
			assert.equal(readLastGraphUpdate(), null);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	for (const label of ["power", "missing"] as const) {
		it(`${label} file runs exactly once and stamps`, async () => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-power-state-"));
			try {
				const powerFile = label === "power"
					? writePowerFile(dir, { state: "power", at: new Date(NOW).toISOString() })
					: path.join(dir, "missing-power-state.json");
				const deps = depsFor();
				assert.deepEqual(await runDailyGraphUpdate(NOW, { powerFile, deps, graph: { enabled: true, updateMode: "daily" } }), { chatsProcessed: 1, runs: 1 });
				assert.deepEqual(deps.calls, ["c1"]);
				assert.equal(readLastGraphUpdate(), NOW, "a successful pass stamps the 24h time");
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		});
	}
});
