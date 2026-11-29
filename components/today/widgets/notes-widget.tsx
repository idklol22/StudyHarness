"use client";

/**
 * 01-T117 — the Notes scratchpad. Plain text lives in localStorage under
 * `lh.widget.notes`; a 400ms debounce keeps typing off the storage hot path.
 * The textarea stops pointerdown so neither page drags nor edit gestures can
 * start from inside the note. A page being hidden or unloaded flushes the
 * pending keystrokes immediately — closing the tab inside the debounce window
 * must not lose the note.
 */

import { useEffect, useRef, useState } from "react";
import type React from "react";
import styles from "../widget-rail.module.css";

const STORAGE_KEY = "lh.widget.notes";
const DEBOUNCE_MS = 400;

type NoteStore = Pick<Storage, "getItem" | "setItem">;
const store = (): NoteStore | undefined =>
	typeof window !== "undefined" && typeof window.localStorage !== "undefined" ? window.localStorage : undefined;

function readNote(): string {
	try {
		return store()?.getItem(STORAGE_KEY) ?? "";
	} catch {
		return "";
	}
}

/** One writer for the debounce, unmount and page-hide paths. Denied storage
 *  (private browsing, quota) never throws into the UI. */
export function writeNote(value: string, target: NoteStore | undefined = store()): void {
	try {
		target?.setItem(STORAGE_KEY, value);
	} catch {
		// Full or unavailable storage is silently ignored.
	}
}

export function NotesWidget() {
	const [text, setText] = useState("");
	const timer = useRef<number | null>(null);
	const latest = useRef("");

	useEffect(() => {
		const saved = readNote();
		latest.current = saved;
		setText(saved);
		const flush = (): void => writeNote(latest.current);
		// `pagehide` fires on navigation/tab close; `visibilitychange` covers
		// mobile tab switches where pagehide is unreliable.
		window.addEventListener?.("pagehide", flush);
		document.addEventListener?.("visibilitychange", onHidden);
		function onHidden(): void { if (typeof document !== "undefined" && document.hidden) flush(); }
		return () => {
			window.removeEventListener?.("pagehide", flush);
			document.removeEventListener?.("visibilitychange", onHidden);
		};
	}, []);

	// Persist the last keystroke even when the tile is toggled off mid-debounce.
	useEffect(() => () => {
		if (timer.current !== null) {
			window.clearTimeout(timer.current);
			timer.current = null;
		}
		writeNote(latest.current);
	}, []);

	const onChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
		const value = event.target.value;
		setText(value);
		latest.current = value;
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			timer.current = null;
			writeNote(latest.current);
		}, DEBOUNCE_MS);
	};

	return (
		<textarea
			aria-label="Notes"
			placeholder="Write a note…"
			value={text}
			onChange={onChange}
			onPointerDown={(event: React.PointerEvent<HTMLTextAreaElement>) => event.stopPropagation()}
			className={`${styles.notesArea ?? "notesArea"} absolute inset-0 block min-w-0 min-h-0`}
		/>
	);
}
