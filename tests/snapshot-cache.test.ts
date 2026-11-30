/** 01-T169 — versioned, sync-read, debounced-write snapshot cache. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SNAPSHOT_SCHEMA_VERSION, createSnapshotCache, type SnapshotStorage } from "../src/lib/snapshot-cache.ts";

function fakeStorage(): SnapshotStorage {
	const values = new Map<string, string>();
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => { values.set(key, value); },
		removeItem: (key) => { values.delete(key); },
		get length() { return values.size; },
		key: (index) => [...values.keys()][index] ?? null,
	};
}

/** Deterministic clock: flush() runs every scheduled write in time order. */
function manualTimers() {
	let clock = 0;
	let sequence = 0;
	const jobs = new Map<number, { at: number; run: () => void }>();
	const schedule = (run: () => void, ms: number) => {
		const id = ++sequence;
		jobs.set(id, { at: clock + ms, run });
		return id as unknown as ReturnType<typeof setTimeout>;
	};
	const cancel = (handle: ReturnType<typeof setTimeout>) => { jobs.delete(handle as unknown as number); };
	const flush = () => {
		while (jobs.size) {
			const [id, job] = [...jobs].sort((a, b) => a[1].at - b[1].at)[0]!;
			clock = job.at;
			jobs.delete(id);
			job.run();
		}
	};
	return { schedule, cancel, flush };
}

function cacheFor(storage: SnapshotStorage, version = SNAPSHOT_SCHEMA_VERSION) {
	const timers = manualTimers();
	const cache = createSnapshotCache({ storage, version, debounceMs: 100, now: () => 7, schedule: timers.schedule, cancel: timers.cancel });
	return { cache, timers };
}

describe("snapshot cache", () => {
	it("reads synchronously and persists on debounced write", () => {
		const storage = fakeStorage();
		const { cache, timers } = cacheFor(storage);
		cache.write("today", { date: "2026-11-30" });
		assert.equal(cache.read("today"), null, "nothing is persisted before the debounce fires");
		assert.equal(cache.pending(), 1);
		timers.flush();
		assert.deepEqual(cache.read("today"), { date: "2026-11-30" });
		assert.equal(cache.pending(), 0);
	});

	it("coalesces a burst into the last value", () => {
		const storage = fakeStorage();
		const { cache, timers } = cacheFor(storage);
		cache.write("library", { subjects: [] });
		cache.write("library", { subjects: ["physics"] });
		cache.write("library", { subjects: ["physics", "maths"] });
		assert.equal(cache.pending(), 1);
		timers.flush();
		assert.deepEqual(cache.read("library"), { subjects: ["physics", "maths"] });
	});

	it("drops old data when the schema version is bumped", () => {
		const storage = fakeStorage();
		const first = cacheFor(storage);
		first.cache.write("subject:physics", { library: "v1" });
		first.timers.flush();
		assert.deepEqual(first.cache.read("subject:physics"), { library: "v1" });

		const upgraded = cacheFor(storage, SNAPSHOT_SCHEMA_VERSION + 1).cache;
		assert.equal(upgraded.read("subject:physics"), null);
		const keys = [...Array(storage.length ?? 0).keys()].map((i) => storage.key?.(i) ?? null);
		assert.equal(keys.some((key) => key?.includes("lh.snapshot.")), false);
	});

	it("rejects a corrupt or wrong-version envelope", () => {
		const storage = fakeStorage();
		const { cache } = cacheFor(storage);
		storage.setItem(`lh.snapshot.v${SNAPSHOT_SCHEMA_VERSION}:today`, JSON.stringify({ version: 0, savedAt: 1, data: { date: "old" } }));
		assert.equal(cache.read("today"), null);
		storage.setItem(`lh.snapshot.v${SNAPSHOT_SCHEMA_VERSION}:today`, "{not json");
		assert.equal(cache.read("today"), null);
	});

	it("flush(key) persists only that key and clear removes everything", () => {
		const storage = fakeStorage();
		const { cache, timers } = cacheFor(storage);
		cache.write("a", 1);
		cache.write("b", 2);
		cache.flush("a");
		assert.equal(cache.read("a"), 1);
		assert.equal(cache.read("b"), null);
		timers.flush();
		assert.equal(cache.read("b"), 2);
		cache.clear();
		assert.equal(cache.read("a"), null);
		assert.equal(cache.read("b"), null);
	});
});
