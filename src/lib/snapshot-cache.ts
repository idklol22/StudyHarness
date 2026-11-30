/**
 * 01-T169 — snapshot-first data.
 *
 * The prerendered HTML has no server behind it on first paint. Every main
 * data hook seeds its state from the last API response kept in localStorage
 * (or IndexedDB-style storage supplied by the caller), then refreshes quietly
 * from /api. Reads are synchronous so there is no loading frame; writes are
 * debounced so a burst of revalidations costs one storage write.
 *
 * The envelope carries a schema version. A bump drops every older envelope,
 * so a shape change can never feed stale data to a newer component.
 */

export const SNAPSHOT_SCHEMA_VERSION = 1;
const PREFIX = "lh.snapshot.v";
const currentPrefix = `${PREFIX}${SNAPSHOT_SCHEMA_VERSION}:`;

interface Envelope<T> {
	version: number;
	savedAt: number;
	data: T;
}

export interface SnapshotStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	readonly length?: number;
	key?(index: number): string | null;
}

export interface SnapshotCacheOptions {
	storage?: SnapshotStorage;
	version?: number;
	debounceMs?: number;
	now?: () => number;
	schedule?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
	cancel?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface SnapshotCache {
	readonly version: number;
	/** Synchronous. Returns null on a miss, corrupt JSON or a schema mismatch. */
	read<T>(key: string): T | null;
	/** Debounced write; call flush() to persist immediately (used by tests). */
	write<T>(key: string, data: T): void;
	flush(key?: string): void;
	clear(): void;
	pending(): number;
}

function memoryStorage(): SnapshotStorage {
	const values = new Map<string, string>();
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => { values.set(key, value); },
		removeItem: (key) => { values.delete(key); },
		get length() { return values.size; },
		key: (index) => [...values.keys()][index] ?? null,
	};
}

function browserStorage(): SnapshotStorage | null {
	try {
		if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
		const storage = (globalThis as { localStorage: SnapshotStorage }).localStorage;
		const probe = "__lh_snapshot_probe__";
		storage.setItem(probe, "1");
		storage.removeItem(probe);
		return storage;
	} catch { return null; }
}

export function createSnapshotCache(options: SnapshotCacheOptions = {}): SnapshotCache {
	const storage = options.storage ?? browserStorage() ?? memoryStorage();
	const version = options.version ?? SNAPSHOT_SCHEMA_VERSION;
	const debounceMs = options.debounceMs ?? 250;
	const now = options.now ?? (() => Date.now());
	const schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms));
	const cancel = options.cancel ?? ((handle) => clearTimeout(handle));
	const fullKey = (key: string) => `${PREFIX}${version}:${key}`;
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	const pendingWrites = new Map<string, string>();

	function purgeOutdated() {
		if (typeof storage.length !== "number" || typeof storage.key !== "function") return;
		for (let index = storage.length - 1; index >= 0; index--) {
			const key = storage.key(index);
			if (key?.startsWith("lh.snapshot.") && !key.startsWith(`${PREFIX}${version}:`)) {
				storage.removeItem(key);
			}
		}
	}

	function read<T>(key: string): T | null {
		const raw = storage.getItem(fullKey(key));
		if (raw === null) { purgeOutdated(); return null; }
		try {
			const envelope = JSON.parse(raw) as Envelope<T>;
			if (envelope.version !== version) {
				storage.removeItem(fullKey(key));
				return null;
			}
			return envelope.data;
		} catch {
			storage.removeItem(fullKey(key));
			return null;
		}
	}

	function write<T>(key: string, data: T) {
		let raw: string;
		try {
			raw = JSON.stringify({ version, savedAt: now(), data } satisfies Envelope<T>);
		} catch { return; /* an unserialisable value is simply not cached */ }
		const keyFull = fullKey(key);
		const previous = timers.get(keyFull);
		if (previous) cancel(previous);
		pendingWrites.set(keyFull, raw);
		timers.set(keyFull, schedule(() => {
			timers.delete(keyFull);
			const value = pendingWrites.get(keyFull);
			pendingWrites.delete(keyFull);
			if (value !== undefined) storage.setItem(keyFull, value);
		}, debounceMs));
	}

	function flush(key?: string) {
		const target = key === undefined ? null : fullKey(key);
		for (const [keyFull, timer] of [...timers]) {
			if (target !== null && keyFull !== target) continue;
			cancel(timer);
			const value = pendingWrites.get(keyFull);
			pendingWrites.delete(keyFull);
			timers.delete(keyFull);
			if (value !== undefined) storage.setItem(keyFull, value);
		}
	}

	function clear() {
		for (const [keyFull, timer] of [...timers]) {
			cancel(timer);
			timers.delete(keyFull);
			pendingWrites.delete(keyFull);
		}
		if (typeof storage.length !== "number" || typeof storage.key !== "function") return;
		for (let index = storage.length - 1; index >= 0; index--) {
			const key = storage.key(index);
			if (key?.startsWith("lh.snapshot.")) storage.removeItem(key);
		}
	}

	return {
		version,
		read,
		write,
		flush,
		clear,
		pending: () => timers.size,
	};
}

/** The shared cache used by the client hooks. SSR falls back to memory. */
export const snapshotCache = createSnapshotCache();

export function readSnapshot<T>(key: string): T | null {
	return snapshotCache.read<T>(key);
}

export function writeSnapshot<T>(key: string, data: T): void {
	snapshotCache.write(key, data);
}

export function flushSnapshots(): void {
	snapshotCache.flush();
}
