import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import { createLogger } from "../electron/main-log.cjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lh-log-"));

it("never recurses on a broken stdout, dedupes repeats, and stops writing to the dead stream", () => {
	const dir = tmp();
	let writes = 0;
	let log: (l: string) => void = () => {};
	const stdout: any = new EventEmitter();
	stdout.write = () => { writes++; log("uncaught: EPIPE"); throw new Error("EPIPE: broken pipe, write"); };
	log = createLogger({ dir, stdout, stderr: new EventEmitter() } as any);
	for (let i = 0; i < 50; i++) log("uncaught: Error: EPIPE: broken pipe, write");
	assert.equal(writes, 1);
	log("other");
	const text = fs.readFileSync(path.join(dir, "main.log"), "utf8");
	assert.equal(text.match(/uncaught: Error/g)?.length, 1);
	assert.match(text, /repeated 49 more times/);
});

it("rotates main.log to main.log.1 past the cap and keeps one backup", () => {
	const dir = tmp();
	const log = createLogger({ dir, stdout: { write() {}, on() {} }, stderr: { on() {} }, maxBytes: 200 } as any);
	for (let i = 0; i < 40; i++) log(`line ${i} ${"x".repeat(30)}`);
	assert.ok(fs.existsSync(path.join(dir, "main.log.1")));
	assert.ok(fs.statSync(path.join(dir, "main.log")).size < 400);
	assert.equal(fs.readdirSync(dir).length, 2);
});
