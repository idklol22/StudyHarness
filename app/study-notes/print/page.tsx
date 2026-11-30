"use client";

/** Print view for exporting notes as a PDF: one note page per sheet, the browser's "Save as PDF" does the rest. */
import { useEffect, useState } from "react";
import { useQueryString } from "@/components/static/route-ids";
import { PAGE_H, PAGE_W, type Notebook } from "@/src/core";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
import { NotePageView, pageImageUrl } from "@/components/study/notes-view";

function Print() {
	// No search-params hook: it would client-render this subtree and put an empty
	// Suspense fallback into the export. Hydration starts with an empty query.
	const query = useQueryString();
	const snapshotKey = `notes:print:${query}`;
	const book = useSnapshot<Notebook>(snapshotKey);
	const [error, setError] = useState("");
	useEffect(() => {
		void (async () => {
			try {
				const res = await fetch(`/api/study/notes?${query}`);
				const data = await res.json() as { notebook?: Notebook; error?: string };
				if (data.notebook) {
					writeSnapshot(snapshotKey, data.notebook);
				} else setError(data.error ?? "Could not load the notes.");
			} catch { setError("Could not reach the app."); }
		})();
	}, [query, snapshotKey]);
	useEffect(() => {
		if (!book?.pages.length) return;
		const images = Array.from(document.images);
		void Promise.all(images.map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.onload = i.onerror = () => r(null); })))).then(() => setTimeout(() => window.print(), 300));
	}, [book]);
	if (error) return <p role="alert" style={{ padding: 24 }}>{error}</p>;
	// A prerenderable shell, never a loading state: the saved notebook appears
	// on the frame after hydration from the same snapshot.
	if (!book) return <div data-testid="print-route-shell" style={{ padding: 24 }}><h1>Study notes</h1></div>;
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
