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

## Client ids

The baked `_` is never used as an id. `components/static/route-ids.ts` reads
the real values from `usePathname()` via `routeIdsFromPathname()` in
`src/static-routes.ts`, which decodes segments and returns `null` for the
placeholder. Links and `router.push` keep real URLs, so client navigation
works without a server.

## No loading states

Page shells are prerendered at build. `src/lib/snapshot-cache.ts` keeps the
last API responses in localStorage under a versioned key: reads are
synchronous and writes are debounced. On first paint Today, the subjects
library, recent subject pages, chat records, tiles, print notes and the theme
come from that snapshot; each screen then refreshes quietly from `/api`, and
a failed refresh keeps the last good data. A schema-version bump drops every
older snapshot instead of feeding a new component an old shape.
