"use client";

/**
 * T133 — the rendered phone note. Prose goes through the app's Markdown
 * pipeline (never a raw textarea or plain <pre>); whole `phone://` media tokens
 * become inline images or audio bars. Every prose byte around a token is kept
 * unchanged, so headings, '#', code fences and tables survive an edit.
 */
import { useState } from "react";
import { HostMarkdown } from "@/components/host-markdown";
import { noteMediaUrl, splitNoteMedia, type NoteMediaLookup, type NoteMediaValue } from "@/src/core";
import { AudioPlayer } from "./audio-player";
import { ImageViewer } from "./image-viewer";

/** Normalize any accepted lookup value to the full info shape. */
function infoOf(value: NoteMediaValue | undefined) {
	if (value == null) return undefined;
	if (typeof value === "string") return { name: value, mime: value };
	return value && typeof value.mime === "string" ? value : undefined;
}

function ImageToken({ sha, alt, subjectId }: { sha: string; alt: string; subjectId: string }) {
	const [failed, setFailed] = useState(false);
	const [open, setOpen] = useState(false);
	if (failed) return <span className="text-muted-foreground">File not available.</span>;
	const src = noteMediaUrl(sha, subjectId);
	return (
		<>
			<button
				type="button"
				aria-label={`Open image ${alt}`}
				onClick={() => setOpen(true)}
				className="block max-w-full rounded-md border border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
			>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					src={src}
					alt={alt}
					loading="lazy"
					data-testid="phone-note-image"
					onError={() => setFailed(true)}
					className="max-w-full rounded-md border border-border object-contain"
				/>
			</button>
			{open && <ImageViewer src={src} alt={alt} onClose={() => setOpen(false)} />}
		</>
	);
}

function AudioToken({ sha, name, subjectId, lookup }: {
	sha: string;
	name: string;
	subjectId: string;
	lookup: NoteMediaLookup;
}) {
	const [failed, setFailed] = useState(false);
	if (failed) return <span className="text-muted-foreground">File not available.</span>;
	const info = infoOf(lookup(sha));
	return <AudioPlayer
		src={noteMediaUrl(sha, subjectId)}
		name={name}
		durationSec={info?.durationSec}
		transcript={info?.transcript}
		onError={() => setFailed(true)}
	/>;
}

export function NoteContent({ text, subjectId, mediaOf, fileName: _fileName = "note.md" }: {
	text: string;
	subjectId: string;
	mediaOf: NoteMediaLookup;
	/** Accepted for parity with the reader; phone notes are Markdown regardless of extension. */
	fileName?: string;
}) {
	const segments = splitNoteMedia(text, mediaOf);
	return (
		<article
			data-testid="phone-note"
			className="mx-auto max-w-[760px] rounded-[10px] border border-border bg-card px-5 py-5 text-sm leading-[1.6]"
		>
			{segments.length === 0 && <span className="text-muted-foreground">No text or attachments.</span>}
			{segments.map((segment, index) => {
				if (segment.kind === "image") {
					return <ImageToken key={`image-${index}`} sha={segment.sha} alt={segment.alt} subjectId={subjectId} />;
				}
				if (segment.kind === "audio") {
					return <AudioToken key={`audio-${index}`} sha={segment.sha} name={segment.name} subjectId={subjectId} lookup={mediaOf} />;
				}
				// Phone notes are Markdown even when a legacy `.txt` has no syntax;
				// shouldRenderMarkdown keeps its meaning for the ordinary PDF reader.
				return <HostMarkdown key={`md-${index}`} text={segment.text} />;
			})}
		</article>
	);
}
