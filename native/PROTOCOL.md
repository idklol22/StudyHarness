# Sidecar protocol (T170)

The native app talks to its backend through a child process over **JSON lines
on stdio**. Lane CA's dispatcher will later speak this same protocol from a
Node single-executable sidecar, so this document is the contract.

* One compact UTF-8 JSON object per line, terminated by `\n`.
* Requests go to the child's **stdin**; responses and chunks come back on its
  **stdout**. Child stderr is discarded by the client.
* `id` is a `u64`, allocated monotonically by the client, and multiplexes
  concurrent requests over one pair of pipes. Lines may arrive in any order;
  a line with an unknown or already-completed `id` is ignored.

## Request (app → sidecar)

```json
{"id":1,"method":"GET","path":"/api/health","headers":{},"body":null}
```

| field | type | notes |
| --- | --- | --- |
| `id` | u64 | unique per connection |
| `method` | string | upper-case HTTP method |
| `path` | string | backend-relative path, e.g. `/api/echo` |
| `headers` | object<string,string> | optional; defaults to `{}` |
| `body` | JSON value | optional; defaults to `null` |

`Request` is declared in `lh-core/src/protocol.rs`; `request_line()` is the one
encoder. Field order is struct order and header keys are sorted (`BTreeMap`),
so encoded lines are stable and testable.

## Response (sidecar → app)

```json
{"id":1,"status":200,"headers":{"content-type":"application/json"},"body":"{\"status\":\"ok\"}"}
```

| field | type | notes |
| --- | --- | --- |
| `id` | u64 | echoes the request |
| `status` | u16 | HTTP status; the client treats 2xx as success |
| `headers` | object<string,string> | optional; defaults to `{}` |
| `body` | string | **raw UTF-8 body**, not a nested JSON object |

`get_json`/`post_json` parse `body` as JSON after the status check. A non-2xx
response becomes `Error::HttpStatus { status, body }`.

## Stream (sidecar → app)

A streaming request is a normal request with a JSON body. Instead of a
terminal response, the child writes one or more chunk lines followed by an
end line:

```json
{"id":2,"chunk":"SGVsbG8g"}
{"id":2,"chunk":"d29ybGQ="}
{"id":2,"end":true}
```

* `chunk` is **base64 of the raw bytes** (standard alphabet, with padding), so
  binary payloads survive JSON lines. `stream()` yields `bytes::Bytes`.
* `{ "id": 2, "end": true }` is the terminal frame. A stream without it ends
  when the child exits.
* The client registers the reply channel when the request is written; an
  `end` frame closes it and removes the id.

## Lifetime, timeouts and restarts

* `SidecarClient::spawn` starts one supervisor task. It owns the child and its
  pipes, writes requests, decodes lines into `Message::{Response,Chunk,End}`,
  and dispatches by id. `tokio::time::timeout` is applied **per request**
  (default 5 s, configurable with `ClientConfig::timeout`); a timed-out id is
  cancelled so a late reply is ignored.
* The child is restarted automatically if it exits or its pipes break. Requests
  in flight at that moment receive `Error::Restarted`; `request()` retries them
  up to three times on the replacement child. Streams end on restart — their
  framing cannot be resumed after a partial delivery.
* `LH_SIDECAR` selects the executable (default: `lh-mock-sidecar`, so the UI
  runs without a backend); `LH_SIDECAR_ARGS` supplies optional whitespace-
  separated arguments.

## Mock sidecar endpoints

`lh-mock-sidecar` implements the protocol for tests and offline UI runs:

| path | behaviour |
| --- | --- |
| `/api/health` | `200`, `{"status":"ok","version":1}` |
| `/api/settings` | `200`, a settings record with `appearance.style = "minimal"` |
| `/api/today` | `200`, `{"status":"4 tasks due today",...}` |
| `/api/subjects` | `200`, `{"status":"12 subjects",...}` |
| `/api/workspace` | `200`, `{"status":"3 columns ready",...}` |
| `/api/echo` | streams the body's `text` field in 8-byte base64 chunks, then `end` |
| anything else | `404`, `{"error":"not_found"}` |

The first five rows are exactly `lh_core::SNAPSHOT_PATHS`, so an offline run
refreshes the whole snapshot with no 404s and every page caption has real
content on the first frame. The real dispatcher has no `/api/health`,
`/api/subjects` or `/api/workspace` route: `lh_core::model::snapshot_route`
translates those cache keys to `/api/themes`, `/api/study/library` and
`/api/graph` for the real sidecar, while the cache keys stay unchanged.

Test hooks via environment variables: `LH_MOCK_DELAY_MS` delays every reply
(timeout tests), `LH_MOCK_EXIT_AFTER=N` exits after N requests (restart tests).

## T172 endpoint fixtures

The mock sidecar serves the shared `lh_core::fixtures` JSON for these read
routes, so the snapshot-first UI can paint every panel offline:

| path | behaviour |
| --- | --- |
| `/api/today?date=` | representative Today payload; `date` query overrides the date |
| `/api/today/widget-pictures` | `{pictures: [...]}`; an empty/absent folder would be an empty rail |
| `/api/usage` | token usage report (`total.calls`, `total.input + output`) |
| `/api/settings` | `{settings: {...}}` — the web app's envelope |
| `/api/settings/prompts` | prompt segments by agent (teacher/prober/practice) |
| `PUT /api/settings/[section]` | replace-whole section write; returns the whole record |
| `/api/keys` | masked status rows and provider list; never a plaintext key |
| `PUT`/`DELETE /api/keys/:id` | length-only masked status acknowledgement |
| `/api/themes`, `/api/models` | theme catalog and model/provider catalog |

Write routes for tasks use `POST /api/today/tasks`,
`PATCH /api/today/tasks/:id` and the native-only `DELETE /api/today/tasks/:id`;
all take/return JSON on the same request/response lines. A key `PUT` body is
`{"value": "…"}` and is never echoed, stored in a status row, or logged.

## T179 chat routes (sidecar protocol)

The native chat uses the web routes unchanged; the stream is transported as base64 chunk
frames exactly like `/api/echo`. `stream_method("GET", …)` lets the client read an SSE GET.

| Method + path | Request body | Response / stream |
| --- | --- | --- |
| `GET /api/chats` | — | `{status, chats:[ChatListItem]}` (cached for the cold frame) |
| `POST /api/chats` | `{title, kind?, placement?, graphContext?, workspace?}` | `{id, title}`; `workspace:true` creates a subject-inferring session |
| `GET /api/chats/:id` | — | the chat record with native `messages` |
| `PUT /api/chats/:id/placement` | `{placement: ChatPlacement \| null}` | `{id, placement}` (subject chips) |
| `POST /api/chat` | `{chatId, input:{type:"text",text}, viewContext?, viewSubjects?}` | `{ok:true}` only — the client must attach to the stream |
| `GET /api/chats/:id/stream` | — | SSE `data:` frames: `agent_start`, `message_start`/`message_update` (FULL partial message), `message_end`, `agent_end`, `turn-settled`, `[DONE]` |
| `POST /api/activity/abort` | `{kind:"turn", id:chatId}` | `{ok:true}`; 409 `not_running` is a benign raced settle |
| `GET /api/study/map` | — | `{map: StudyMap}` — subject/topic/idea tree for the 3D graph |

The mock sidecar implements these routes with an in-memory session store and a canned token
stream, so the native chat and graph run offline with no loading state.

## Assumptions made for phase 1

The spec fixes the wire shape but not these details; phase 1 uses:

* `id` is a number, `headers` is a string→string map, `body` is raw UTF-8 text
  for JSON endpoints and base64 chunks for streams.
* A non-2xx status is an error to the caller rather than a fallback value.
* Retrying an interrupted non-stream request is acceptable at this stage; the
  real dispatcher can opt into idempotency keys later without changing the
  wire format (an extra header).
