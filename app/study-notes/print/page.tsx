"use client";

/** Print view for exporting notes as a PDF: one note page per sheet, the browser's "Save as PDF" does the rest. */
import { useEffect, useState } from "react";
import { PAGE_H, PAGE_W, type Notebook } from "@/src/core";
import { NotePageView, pageImageUrl } from "@/components/study/notes-view";

/**
 * T167 review — reading the URL during the static prerender suspends, and an
 * empty fallback paints a blank panel. The query is read in an effect (never
 * on the first paint) and the last notebook on this device is painted
 * synchronously instead. The API reconciles quietly.
 */
const PRINT_CACHE_KEY = "lh:print-notes-cache";

function cachedNotebook(key: string): Notebook | null {
	try {
		const raw = window.localStorage.getItem(key);
		return raw ? JSON.parse(raw) as Notebook : null;
	} catch { return null; }
}

function Print() {
	const [book, setBook] = useState<Notebook | null>(() => cachedNotebook(PRINT_CACHE_KEY));
	const [error, setError] = useState("");
	useEffect(() => {
		const query = typeof window.location?.search === "string" ? window.location.search.replace(/^\?/, "") : "";
		const key = query ? `lh:print-notes:${query}` : PRINT_CACHE_KEY;
		const cached = cachedNotebook(key) ?? cachedNotebook(PRINT_CACHE_KEY);
		if (cached) setBook(cached);
		void (async () => {
			try {
				const res = await fetch(`/api/study/notes?${query}`);
				const data = await res.json() as { notebook?: Notebook; error?: string };
				if (data.notebook) {
					setBook(data.notebook);
					try {
						window.localStorage.setItem(key, JSON.stringify(data.notebook));
						window.localStorage.setItem(PRINT_CACHE_KEY, JSON.stringify(data.notebook));
					} catch { /* private mode */ }
				} else setError(data.error ?? "No notes are available for this print.");
			} catch { setError("Printing uses the notes already on this device."); }
		})();
	}, []);
	useEffect(() => {
		if (!book?.pages.length) return;
		const images = Array.from(document.images);
		void Promise.all(images.map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.onload = i.onerror = () => r(null); })))).then(() => setTimeout(() => window.print(), 300));
	}, [book]);
	if (error && !book?.pages.length) return <p role="alert" style={{ padding: 24 }}>{error}</p>;
	if (!book?.pages.length) return <p style={{ padding: 24 }}>No notes to print yet.</p>;
	return (
		<div style={{ background: "var(--lh-np-paper)" }}>
			<style>{`@page { size: ${PAGE_W}px ${PAGE_H}px; margin: 0 } html, body { background: var(--lh-np-paper); -webkit-print-color-adjust: exact; print-color-adjust: exact } @media print { body { margin: 0 } [data-testid="note-page"] { break-after: page } }`}</style>
			{book.pages.map((p, i) => <NotePageView key={p.id} page={p} number={i + 1} notebook={book} scale={1} tool="view" imageUrl={pageImageUrl} />)}
		</div>
	);
}

export default function Page() {
	return <Print />;
}
