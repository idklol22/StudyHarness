# Study Space tile contract

This folder is the **public tile contract** for the Workspace study space. It is
shipped ahead of the interaction-heavy shell work so later lanes (PDF, slides,
note, chat) can add real renderers without changing the workspace.

- Pure types/helpers live in `src/core/study-space/kinds.ts` and are re-exported
  by the single core barrel (`@/src/core`). Components import core **only** from
  that barrel — never a nested path (see `eslint.config.mjs`).
- The registry/context lives in `tile-registry.tsx` (a client module).
- The shared placeholder renderer lives in `tiles/placeholder-tile.tsx`.

## The data model

```ts
type TileKind = "pdf" | "slides" | "note" | "chat" | "generated";

type TileRef = {
  id: string;
  kind: TileKind;
  subjectId: string;
  fileId?: string;
  chatId?: string;
  title: string;
  state?: Record<string, unknown>;
};
```

- `id` is unique within the workspace; create one with `makeTileId()` from the
  core barrel. The shell's reducer rejects a duplicate id (it never overwrites).
- `subjectId` points at a subject in the Study library. The `subject` prop given
  to a renderer comes from the library entry matching `tile.subjectId` (it is
  absent when that entry cannot be found).
- `fileId` / `chatId` identify the underlying material or chat. File-backed
  kinds (`pdf`, `slides`, `note`, `generated`) set `fileId`; `chat` sets `chatId`.
- `state` is renderer-owned, opaque data persisted with the tile. It is always
  treated as an unknown record: malformed values (null, arrays, strings) must
  never crash a consumer.

## Adding a real renderer

1. Build a component that accepts the contract props:

   ```ts
   type TileComponentProps = {
     tile: TileRef;
     focused: boolean;
     setState(partial: Record<string, unknown>): void;
     openTile(ref: TileRef, opts?: { column?: number; focus?: boolean; stackOn?: string }): void;
     subject?: Subject;
   };
   ```

   - `setState(partial)` is merged into `tile.state` **by the tile slot** (which
     belongs to the shell in the next lane). Renderers only call it with a
     partial patch; they never mutate `tile` themselves.
   - `openTile(ref, opts)` asks the shell to open/focus another tile. `opts.column`
     picks a target column, `opts.focus` requests focus, and `opts.stackOn`
     names an existing tile id to stack the new window below it (never a tab).
   - `focused` is information only. Focus is signalled visually by the slot's
     ring — a renderer must **not** draw its own focus background or border.
   - Renderers inherit the tile slot's full size and must not paint a background
     of their own (the slot owns the surface and border). Use `h-full`.

2. Register it **once, at module load** — never during render:

   ```ts
   import { registerTileKind } from "@/components/study-space/tile-registry.tsx";
   registerTileKind("pdf", PdfTile);
   ```

   Registering at module scope is correct. Registering inside a component render
   is not; if registration must be deferred to an effect, guard it so it runs
   exactly once (e.g. a ref), otherwise React re-renders would re-register on
   every commit.

3. Make sure the shell imports your module. The registry is **last-registration-
   wins**: a second `registerTileKind` for the same kind replaces the first. The
   shell imports `tiles/placeholder-tile.tsx` first so the placeholders exist;
   a real renderer's module-load registration later in the import order wins.

`tileComponent(kind)` returns the currently registered component (or `undefined`
if that kind has never been registered). `registeredTileKinds()` lists the kinds
that currently have a renderer. `registerTileKind` throws on an unknown kind.

## Reading the workspace API

`StudySpaceProvider` publishes a `StudySpaceApi` value supplied by the shell:

```ts
type StudySpaceApi = {
  tiles: TileRef[];
  openTile(ref: TileRef, opts?): void;
  closeTile(id: string): void;
  focusTile(id: string): void;
  visibleContext(): VisibleContextEntry[];
};
```

Call `useStudySpace()` anywhere under the provider to read it; it throws a clear
error when used outside a provider.

`visibleContext()` returns an ordered list of what is currently visible. It is
backed by the pure helper `visibleContextOf(tiles, orderedIds)` from the core
barrel: ids are visited in order, unknown ids are skipped, repeats are deduped,
and each entry is `{ kind, fileId?, title, page? }`. Nothing is mutated. The
provider/shell passes the ordered open-tile ids — that order is the context
order.

## Page contract (PDF / slides)

`state.page` is the page contract: PDF and slides tiles **must** write the
current page into `tile.state` via `setState({ page: n })`. `visibleContext()`
reads it and emits a clamped, floored `page` (>= 1) on the matching entry. A
non-finite page is dropped. Any other renderer state is allowed but is not part
of the visible-context contract.

## Placeholders

`PlaceholderTile` is one shared renderer registered for all five kinds. It
renders a Lucide icon, the tile title and a muted "opens here" line, tagged with
`data-testid="tile-<kind>"`. It uses no colour literals and no background, and
leaves focus styling to the slot. Later lanes replace it via `registerTileKind`.
