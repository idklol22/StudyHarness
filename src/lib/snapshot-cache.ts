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
 *
 * Reads are also exposed through useSyncExternalStore: the reference for a
 * given key stays stable until its stored bytes change, and the server
 * snapshot is always empty. Hydration therefore starts from the same empty
 * value the build server rendered and React re-renders with the real snapshot
 * immediately afterwards, instead of disagreeing on the first render.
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
	/** `read` without storage cleanup — safe to call during a React render. */
	peek<T>(key: string): T | null;
	/** Subscribe to committed writes (useSyncExternalStore). */
	subscribe(listener: () => void): () => void;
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
	// useSyncExternalStore requires a referentially stable value: reparse only
	// when the stored bytes actually change.
	const parsed = new Map<string, { raw: string; value: unknown }>();
	const listeners = new Set<() => void>();
	const notify = () => { for (const listener of [...listeners]) listener(); };
	const invalidate = (key: string) => { parsed.delete(key); };

	function purgeOutdated() {
		if (typeof storage.length !== "number" || typeof storage.key !== "function") return;
		for (let index = storage.length - 1; index >= 0; index--) {
			const key = storage.key(index);
			if (key?.startsWith("lh.snapshot.") && !key.startsWith(`${PREFIX}${version}:`)) {
				storage.removeItem(key);
				invalidate(key);
			}
		}
	}

	function decode<T>(keyFull: string, raw: string | null): T | null {
		if (raw === null) { invalidate(keyFull); return null; }
		const cached = parsed.get(keyFull);
		if (cached && cached.raw === raw) return cached.value as T | null;
		try {
			const envelope = JSON.parse(raw) as Envelope<T>;
			if (envelope.version !== version) { invalidate(keyFull); return null; }
			parsed.set(keyFull, { raw, value: envelope.data });
			return envelope.data;
		} catch {
			invalidate(keyFull);
			return null;
		}
	}

	function read<T>(key: string): T | null {
		const keyFull = fullKey(key);
		const raw = storage.getItem(keyFull);
		if (raw === null) { purgeOutdated(); invalidate(keyFull); return null; }
		return decode<T>(keyFull, raw);
	}

	function peek<T>(key: string): T | null {
		const keyFull = fullKey(key);
		return decode<T>(keyFull, storage.getItem(keyFull));
	}

	function subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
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
			if (value !== undefined) {
				storage.setItem(keyFull, value);
				invalidate(keyFull);
				notify();
			}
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
			if (value !== undefined) {
				storage.setItem(keyFull, value);
				invalidate(keyFull);
				notify();
			}
		}
	}

	function clear() {
		for (const [keyFull, timer] of [...timers]) {
			cancel(timer);
			timers.delete(keyFull);
			pendingWrites.delete(keyFull);
			invalidate(keyFull);
		}
		notify();
		if (typeof storage.length !== "number" || typeof storage.key !== "function") return;
		for (let index = storage.length - 1; index >= 0; index--) {
			const key = storage.key(index);
			if (key?.startsWith("lh.snapshot.")) storage.removeItem(key);
		}
	}

	// Another window (or the in-process backend) updating the record must
	// refresh mounted screens too. The listener is inert outside a browser.
	try {
		const target = globalThis as unknown as { addEventListener?: (type: string, listener: (event: { key?: string | null }) => void) => void };
		if (typeof target.addEventListener === "function") {
			target.addEventListener("storage", (event) => {
				if (event.key?.startsWith("lh.snapshot.")) { invalidate(event.key); notify(); }
			});
		}
	} catch { /* non-browser storage: nothing to listen to */ }

	return {
		version,
		read,
		peek,
		subscribe,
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

/** Persist a debounced write now (used for the pre-paint theme payload). */
export function flushSnapshot(key?: string): void {
	snapshotCache.flush(key);
}

export function flushSnapshots(): void {
	snapshotCache.flush();
}

/**
 * 01-T176 review — a fetched value belongs to the key it was fetched for.
 *
 * `useSnapshot` already follows the CURRENT key. A fetch that started under
 * the previous key can resolve after a chat/notebook/scope/material switch;
 * merging it with `??` lets the old record win the first paint under the new
 * key (another chat's messages, another notebook's pages, etc.). Keep the key
 * beside the fetched value and accept it only when it matches the key we are
 * rendering now; otherwise fall back to the new key's snapshot (or null, the
 * honest empty state).
 */
export interface KeyedValue<T> {
	key: string;
	value: T;
}

export function keyedSnapshot<T>(fetched: KeyedValue<T> | null | undefined, key: string, cached: T | null): T | null {
	return fetched !== null && fetched !== undefined && fetched.key === key ? fetched.value : cached;
}
