"use client";

/**
 * 01-T117 — the Notes scratchpad. Plain text lives in localStorage under
 * `lh.widget.notes`; a 400ms debounce keeps typing off the storage hot path.
 * The textarea stops pointerdown so neither page drags nor edit gestures can
 * start from inside the note.
 */

import { useEffect, useRef, useState } from "react";
import type React from "react";
import styles from "../widget-rail.module.css";

const STORAGE_KEY = "lh.widget.notes";
const DEBOUNCE_MS = 400;

function readNote(): string {
	try {
		if (typeof window === "undefined" || typeof window.localStorage === "undefined") return "";
		return window.localStorage.getItem(STORAGE_KEY) ?? "";
	} catch {
		return "";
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
	}, []);

	// Persist the last keystroke even when the tile is toggled off mid-debounce.
	useEffect(() => () => {
		if (timer.current !== null) {
			window.clearTimeout(timer.current);
			timer.current = null;
		}
		try {
			if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
				window.localStorage.setItem(STORAGE_KEY, latest.current);
			}
		} catch {
			// Denied storage must never blank the tile.
		}
	}, []);

	const onChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
		const value = event.target.value;
		setText(value);
		latest.current = value;
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			timer.current = null;
			try {
				if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
					window.localStorage.setItem(STORAGE_KEY, latest.current);
				}
			} catch {
				// Full or unavailable storage is silently ignored.
			}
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
