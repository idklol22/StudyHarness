"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_BYTES = 10 * 1024 * 1024;

/** Main-process logger. Never throws, never recurses, never writes to a broken
 *  stdout (an EPIPE'd stdout used to loop uncaughtException -> log -> EPIPE and
 *  grew main.log to 21 GB), collapses repeated identical lines, and rotates
 *  main.log to main.log.1 past 10 MB (one backup kept). */
function createLogger({ dir, stdout = process.stdout, stderr = process.stderr, maxBytes = MAX_BYTES, now = () => new Date() }) {
	let busy = false;
	let stdoutDead = false;
	let last = null;
	let repeats = 0;
	let size = -1;
	const file = path.join(dir, "main.log");
	for (const stream of [stdout, stderr]) {
		try { stream?.on?.("error", () => { if (stream === stdout) stdoutDead = true; }); } catch { /* none */ }
	}
	const append = (text) => {
		try {
			fs.mkdirSync(dir, { recursive: true });
			if (size < 0) { try { size = fs.statSync(file).size; } catch { size = 0; } }
			if (size > maxBytes) {
				try { fs.renameSync(file, `${file}.1`); } catch { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } }
				size = 0;
			}
			fs.appendFileSync(file, text);
			size += Buffer.byteLength(text);
		} catch { /* best effort */ }
	};
	const emit = (line) => {
		const stamp = now().toISOString();
		if (!stdoutDead) {
			try { stdout.write(`[lh ${stamp}] ${line}\n`); } catch { stdoutDead = true; }
		}
		append(`[${stamp}] ${line}\n`);
	};
	return function log(line) {
		if (busy) return;
		busy = true;
		try {
			const text = String(line);
			if (text === last) { repeats++; return; }
			if (repeats > 0) emit(`(previous line repeated ${repeats} more times)`);
			last = text; repeats = 0;
			emit(text);
		} catch { /* logging must never throw */ } finally { busy = false; }
	};
}

module.exports = { createLogger, MAX_BYTES };
