# Static export (01-T169)

The Electron renderer has no server at runtime. Lane CB produces a prerendered
site in `out/`; lane CA serves it from `app://lh/` and dispatches relative
`/api/...` fetches directly to the bundled route handlers.

## Build

```sh
npm run build:static
```

`scripts/build-static.mjs` sets `LH_STATIC_EXPORT=1` and runs `next build`.
`next.config.ts` then switches `output` from `standalone` to `export`, writes
`out/`, sets `images.unoptimized`, and uses `trailingSlash: true` so every
route has a stable `index.html` filename. The normal `npm run build` and
`npm run dev` are unchanged.

Route handlers, `proxy.ts` and `instrumentation.ts` require a Node server and
cannot be part of an export. The static build parks those paths outside `app/`
while it runs and restores them in a `finally` block, even on failure. The
handlers themselves are bundled by lane CA; the renderer only calls their
relative `/api/...` URLs.

## Dynamic page variants (01-T182)

Every dynamic route has two thin page files: `page.server.tsx` (dev and the
normal standalone build) and `page.static.tsx` (the export). Next reads route
segment config from the page file's AST and only accepts literals, so
`dynamicParams` cannot be computed from the flag at runtime. `pageExtensions`
in `next.config.ts` selects the variant: `server.tsx` is a page in dev/server
builds, `static.tsx` in the export. The server variant has no segment config,
so a subject, topic, material or chat created after compile still renders on
demand. Only the static variant exports `dynamicParams = false` with the
placeholder-only `generateStaticParams`, which is what the rewrite table below
relies on. `tests/static-dynamic-params.test.ts` guards both sides.

## The rewrite rule CA must apply

Every dynamic route is prerendered once with a single placeholder param `_`.
`src/static-routes.ts` is the machine-readable contract (import
`DYNAMIC_ROUTES`, `rewriteToExportedHtml` or `exportedHtmlFor`); the table below
is the same data in prose. A real URL is served from the exported HTML file:

| Real URL | Exported file |
| --- | --- |
| `/subjects/<id>` | `/subjects/_/index.html` |
| `/subjects/<id>/<topicId>` | `/subjects/_/_/index.html` |
| `/subjects/<id>/read/<materialId>` | `/subjects/_/read/_/index.html` |
| `/chat/<id>` | `/chat/_/index.html` |
| `/plugins/<pluginId>/<viewId>` | `/plugins/_/_/index.html` |

The reader route is checked before the topic route so `read` is never treated
as a topic id. `/chat/new` has its own file and is never rewritten to
`/chat/_/index.html`. Fixed pages (`/`, `/subjects`, `/workspace`, `/settings`,
`/tiles`, `/study-notes/print`, `/chat/new`) are served from their own
`index.html`.

Rule: serve the exact file if it exists; otherwise match the URL against the
table above and serve that HTML, preserving the original URL in the address
bar. Query strings and hashes are not part of the match.

## RSC / prefetch requests

An exported app has no flight payload to stream. `src/static-routes.ts`
exports `STATIC_RSC_POLICY` (`strategy: "serve-html"`) and `isRscRequest()` for
this contract: for a request carrying `?_rsc=…` or the `RSC: 1` header, CA
serves **the same prerendered HTML document** as for the plain pathname, with
`Content-Type: text/html`. Do not synthesize an RSC stream or answer with an
empty body — that leaves `/settings` and the other redirect pages blank.
The app itself does not rely on this: `SettingsScreen`, `HomeScreen` (`?view=map`),
and the chat/tiles 404 redirects now use `window.location.replace` in the
export (`src/lib/static-navigation.ts`), which is a deterministic full
document load. The dev/server build keeps `router.replace`.

## Client ids

The baked `_` is never used as an id. `components/static/route-ids.ts` reads
the real values from `window.location.pathname` (via `useSyncExternalStore`,
with an empty server snapshot so hydration cannot mismatch) and decodes them
with `routeIdsFromPathname()` in `src/static-routes.ts`, which returns `null`
for the placeholder. Query strings are likewise read from
`window.location.search` in an effect, never with `useSearchParams()` — that
hook would client-render the subtree and write an empty fallback into the
HTML. Links and `router.push` keep real URLs, so client navigation works
without a server.

Snapshot reads go through `useSnapshot()` (`src/lib/use-snapshot.ts`), a
`useSyncExternalStore` wrapper over the versioned cache: the build renders an
empty value, hydration re-renders with the saved data in the same commit, and
no React mismatch or empty flash occurs. A `200 {settings: null}` response is
treated as "no update" while a snapshot exists (first boot / file-access
error); only an explicit clear drops saved UI state.

## Pre-paint theme

The prerendered HTML carries factory palette attributes. A blocking inline
script in the static layout's head reads the versioned `settings` snapshot and
the precomputed `theme-boot` payload written by `ThemeSeed`, then sets the
`<html>` class, `data-*` attributes and CSS variables before the first frame —
including imported custom themes. `ThemeSeed` afterwards only syncs React
state to that palette and quietly refreshes `/api/settings`.

## Verification

`npx tsx scripts/verify-static.mts` serves `out/` through the rewrite rule and
asserts route-specific content markers (`STATIC_CONTENT_MARKERS` in
`src/static-routes.ts`) on every page, plus the absence of build-machine data.
`tests/static-*.test.ts` keep those assertions, the hydration behaviour and
the RSC policy as regressions.

## No loading states

Page shells are prerendered at build. `src/lib/snapshot-cache.ts` keeps the
last API responses in localStorage under a versioned key: reads are
synchronous and writes are debounced. On first paint Today, the subjects
library, recent subject pages, chat records, tiles, print notes and the theme
come from that snapshot; each screen then refreshes quietly from `/api`, and
a failed refresh keeps the last good data. A schema-version bump drops every
older snapshot instead of feeding a new component an old shape.
