/**
 * T127 — the one shared placeholder renderer, registered for every tile kind
 * at module load. The shell imports this module once so the registry is never
 * empty; later lanes import `registerTileKind` from `../tile-registry.tsx` at
 * THEIR module load and replace a placeholder for the kind they own (last
 * registration wins — see README.md).
 *
 * Pure: no hooks, no state, no browser access. The tile slot owns the surface,
 * border and focus ring; the placeholder inherits its full size and adds no
 * background of its own.
 */
import { FileTextIcon, MessageSquareIcon, PresentationIcon } from "lucide-react";
import { TILE_KINDS, type TileComponentProps, type TileKind } from "@/src/core";
import { registerTileKind } from "../tile-registry.tsx";

function PlaceholderIcon({ kind }: { kind: TileKind }) {
	if (kind === "slides") return <PresentationIcon size={28} aria-hidden="true" />;
	if (kind === "chat") return <MessageSquareIcon size={28} aria-hidden="true" />;
	return <FileTextIcon size={28} aria-hidden="true" />;
}

/** The placeholder shown until a real renderer is registered for a kind. */
export function PlaceholderTile({ tile }: TileComponentProps) {
	return (
		<div
			data-testid={`tile-${tile.kind}`}
			className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center"
		>
			<PlaceholderIcon kind={tile.kind} />
			<span className="text-[13px] text-foreground">{tile.title}</span>
			<p className="text-[11px] text-muted-foreground">opens here</p>
		</div>
	);
}

// Module side effect: seed all five kinds. NEVER move this into a render body —
// registerTileKind is a module-load operation (README documents the guard).
for (const kind of TILE_KINDS) registerTileKind(kind, PlaceholderTile);
