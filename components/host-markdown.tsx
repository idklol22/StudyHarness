"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { ExtraProps } from "streamdown";
import { displayOnlyPlugins, MessageResponse } from "@/components/ai-elements/message";
import { MarkdownDisplayOnlyContext, mdComponents } from "@/components/md-blocks";
import { cn } from "@/lib/utils";

/** Streamdown's default image adds a download button independently of its
 * controls setting. Keep its image styling and passive error fallback here,
 * without changing the image component used by ordinary transcripts. */
function StaticMarkdownImage({ className, src, alt, node, onLoad, onError, ...props }: ComponentProps<"img"> & ExtraProps) {
	const image = useRef<HTMLImageElement>(null);
	const [failed, setFailed] = useState(false);
	// Notes and imported files update in place (no key={text}), so the same
	// <img> can be handed a different src. Recheck its load state per src:
	// a cached failure on the new URL must show the fallback, and a valid
	// replacement must clear the old one even when no load/error event fires.
	useEffect(() => {
		if (image.current?.complete) setFailed(image.current.naturalWidth === 0);
	}, [src]);
	const fallback = failed && props.width == null && props.height == null;
	if (!src) return null;
	return (
		<div className="group relative my-4 inline-block" data-streamdown="image-wrapper">
			{/* The Markdown pipeline owns URL sanitization, just as in chat. */}
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				alt={alt}
				className={cn("max-w-full rounded-lg", fallback && "hidden", className)}
				data-streamdown="image"
				onError={event => { setFailed(true); onError?.(event); }}
				onLoad={event => { setFailed(false); onLoad?.(event); }}
				ref={image}
				src={src}
				{...props}
			/>
			{fallback && <span className="text-muted-foreground text-xs italic" data-streamdown="image-fallback">Image not available</span>}
			<div className="pointer-events-none absolute inset-0 hidden rounded-lg bg-black/10 group-hover:block" />
		</div>
	);
}

// Resolve lazily: the existing message/plugin-host module graph is cyclic.
// Once initialized, the module-scoped identity stays stable across snapshots.
let components: typeof mdComponents & { img: typeof StaticMarkdownImage };
function getComponents() {
	return components ??= { ...mdComponents, img: StaticMarkdownImage };
}
const linkSafety = { enabled: false };

/** Complete, display-only Markdown snapshots through the actual host message
 * pipeline. Notes and imported .md files are WYSIWYG: the source is rendered
 * verbatim, so the presentation-only tool-math recovery in ToolContentResponse
 * must NOT run here, and remark-breaks (a chat-streaming device) is absent from
 * `displayOnlyPlugins`. The local profile never changes transcript controls or
 * plugin renderers. There is deliberately NO `key={text}` here: a keystroke
 * updates the tree in place, so Mermaid, syntax highlighting and copy corners
 * are not torn down and remounted on every edit. Async work is cancelled by
 * its own effects (MermaidInline's `cancelled` guard, CodeBlock's keyed
 * remount on source change). */
export function HostMarkdown({ text }: { text: string }) {
	return (
		<MarkdownDisplayOnlyContext.Provider value={true}>
			<MessageResponse
				mode="static"
				isAnimating={false}
				controls={false}
				components={getComponents()}
				linkSafety={linkSafety}
				plugins={displayOnlyPlugins}
			>
				{text}
			</MessageResponse>
		</MarkdownDisplayOnlyContext.Provider>
	);
}
