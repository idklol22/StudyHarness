"use client";

/**
 * T128 — the real PDF tile. The tile slot owns the surface (title bar, border,
 * focus ring); this renderer only fills the body. The reader stays the single
 * owner of its scrolling/zoom UI and reports committed page changes back so
 * `tile.state.page` can feed `visibleContext()`.
 */
import { useRef } from "react";
import {
	ASK_ABOUT_EVENT,
	pagePatch,
	type AskAboutDetail,
	type TileComponentProps,
} from "@/src/core";
import { PdfReaderView } from "@/components/study/pdf-reader";
import { registerTileKind } from "../tile-registry.tsx";

export function PdfTile({ tile, setState }: TileComponentProps) {
	// A tile keeps its OWN start page. Never let a later state patch re-drive the
	// live reader through the `page` prop (that would fight the scroll tracker).
	const startPage = useRef(pagePatch(tile.state?.page)?.page);

	const onPageChange = (page: number) => {
		const patch = pagePatch(page, tile.state?.page);
		if (patch) setState(patch);
	};

	const onAskAbout = (text: string, page: number) => {
		const detail: AskAboutDetail = {
			text,
			subjectId: tile.subjectId,
			...(tile.fileId ? { fileId: tile.fileId } : {}),
			page,
		};
		window.dispatchEvent(new CustomEvent<AskAboutDetail>(ASK_ABOUT_EVENT, { detail }));
	};

	return (
		<div className="h-full min-h-0">
			<PdfReaderView
				materialId={tile.fileId!}
				compact
				page={startPage.current}
				onPageChange={onPageChange}
				onAskAbout={onAskAbout}
			/>
		</div>
	);
}

// Module side effect, never in a render body: last registration wins.
registerTileKind("pdf", PdfTile);
// Slides are PDFs too: one continuous scrollable, zoomable viewer for both.
registerTileKind("slides", PdfTile);
