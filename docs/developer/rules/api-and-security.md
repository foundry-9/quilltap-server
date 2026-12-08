# API routes and the security boundary

Read before adding or changing an API route, a WebSocket handler, anything that serves bytes, resolves a stored or model-supplied path, or fetches a URL on the server. Part of the [rules index](README.md); the rules that apply to every task are in [CLAUDE.md](../../../CLAUDE.md).

## API architecture

**API routes:** new routes only under `/api/v1/` with the action-dispatch pattern (see below). Use middleware from `@/lib/api/middleware` and helpers from `@/lib/api/responses`.

All new routes live under `/api/v1/`:

- **Collection:** `/api/v1/[resource]` · **Item:** `/api/v1/[resource]/[id]` · **System:** `/api/v1/system/[feature]`

Use the `?action=` query parameter instead of per-action routes:

```ts
import { API } from '@/lib/api/contract';
import { createContextParamsHandler, withActionDispatch } from '@/lib/api/middleware';

// POST /api/v1/characters/[id]?action=favorite
export const POST = createContextParamsHandler<{ id: string }>(
  withActionDispatch(API['/api/v1/characters/[id]'].POST, { favorite: handleFavorite, avatar: handleAvatar }, handleDefaultPost)
);
```

- **Context:** `createContextHandler` / `createContextParamsHandler` (`@/lib/api/middleware`); `createContextFreeHandler` for a route that must answer with no request context (unlock, setup, start-up status, the theme list).
- **Action dispatch:** every route, verb and `?action=` name is declared once in the registry, `lib/api/contract/` (`resources/<name>.ts`, one per URL segment after `/api/v1/`; `families/` for the shapes a route factory builds, which take a route's extra action names). A new route, verb or action is added there in the same change. The dispatch primitives take the verb's entry first and are typed by it: `withActionDispatch(API[path].VERB, table, fallback)` / `withCollectionActionDispatch(…)` for handlers that take `(request, context, params)`, `dispatchAction(req, API[path].VERB, { name: () => … }, fallback)` when the handler has already loaded the entity and its thunks close over it (`@/lib/api/middleware/actions`). The table must name exactly the declared actions (a missing or an extra one, spread-in included, is a `tsc` error); the fallback is required when the entry has a `default` and refused when it has none; a verb with no actions does not dispatch. A route factory takes its entry from the caller as `contract`. **The request wrappers refuse an undeclared action first:** `createContextHandler`, `createContextParamsHandler` and `createContextFreeHandler` call `refuseUndeclaredAction` → `checkDeclaredAction` (`lib/api/contract/check.ts`), which matches the URL against the registry (`matchRoute`) and answers 400 `{ error: 'Unknown action: <name>', availableActions }` before the start-up wait, the 423 and the handler. **Never read `?action=` by hand** — no action → the fallback CRUD verb, a declared action → its handler, anything else → 400; an unknown action never reaches a default that deletes, creates or restores. `__tests__/unit/lib/api/contract/registry-completeness.test.ts` holds every route file to its entry and every verb to a wrapper; `client-action-literals.test.ts` holds the client's `?action=` URLs to the registry.
- **Responses:** `successResponse`, `errorResponse`, `notFound`, `badRequest`, `validationError`, `created`, … (`@/lib/api/responses`)
- **Inputs:** a body is parsed by a Zod schema derived from the entity (strict; updates via `patchSchemaOf`) and a present-but-invalid body is a 400 — the middleware turns a thrown `ZodError` or an unparseable body (`RequestBodyParseError`, `lib/api/request-body.ts`) into one; use `readJsonBody` where empty and malformed differ. Paging is `readPagination`, `Content-Disposition` is `buildContentDisposition` (grep-test).

Legacy non-v1 routes were removed in v2.8. Exceptions that remain: `/api/health`, `/api/plugin-routes/[...path]`, `/api/themes/*`. Note content/character/chat **API** paths stay at `/api/v1/characters`, `/api/v1/chats`, `/api/v1/projects` even though their UI routes were renamed (below). Full reference: [API.md](../API.md).

## The network boundary

**The network boundary is one gate and a loopback bind.** Quilltap has no login, so `checkRequestOrigin` (`lib/api/request-origin.ts`) is the only thing between the API and other web pages: `proxy.ts` and `lib/realtime/upgrade-auth.ts` both call it (unknown `Host` refused; cross-site/cross-origin API requests refused; no CORS headers, ever). The server binds `127.0.0.1` unless `QUILLTAP_HOST` / `--host` says otherwise; extra host names come from `BASE_URL` and `QUILLTAP_ALLOWED_HOSTS`. A browser `Origin` other than the request's own is accepted only when it is `BASE_URL`'s whole origin (scheme, host and port) or matches a `QUILLTAP_ALLOWED_HOSTS` entry by host name (`allowedOriginsFromEnv`). Never add an `Access-Control-Allow-*` header or a second origin check.

## Untrusted paths, bytes and URLs

**Untrusted paths, bytes and URLs each have one door.** A path built from anything stored, imported or model-supplied resolves through `resolveInside` (`lib/paths/resolve-inside.ts`, realpath-aware) — never a `startsWith` or `includes('..')` check. User-supplied bytes are served by `serveStoredBytes` (`lib/api/serve-stored-bytes.ts`: inline only for raster images, PDF and plain text; `nosniff` + sandbox CSP), and `next.config.js` leaves its page CSP off those routes so theirs survives — a new byte route joins both. Bytes served under a stable id (`/api/v1/files/[id]`, its thumbnail, the storage-key proxy) can change under that id (an overwrite upload keeps the fileId; an edit on disk keeps the key), so they are never `immutable`: they send `REVALIDATE_CACHE_CONTROL` with a `storedBytesETag` of the row's sha256 and size and answer a matching `If-None-Match` through `ifNoneMatchHits` / `notModifiedResponse` (all in `serve-stored-bytes.ts`). A server-side fetch of a URL the user, an import or a model supplied goes through `safeFetch` (`lib/net/safe-fetch.ts`: public addresses, per-hop redirect checks, byte cap); provider API calls are exempt. A plugin reaches the same `safeFetch` through the `safeFetch` host service (`hostSafeFetch` in `lib/plugins/host-services.ts`; `hostFetch` in the SDK's `/runtime`), never with a resolver or address check of its own: the service never passes `allowPrivate`, always asks for `Accept-Encoding: identity`, and takes a plugin's own rule as `allowUrl` (asked before every hop, a string refuses with code `REFUSED`), `redirect: 'manual'`, `overflow: 'truncate'` and `schemes`. A failure rejects with an `Error` whose `code` is the `SafeFetchErrorCode`. `plugin-address-check-guard.test.ts` fails on a plugin source that imports `dns` or `net` (NanoGPT's and Z.AI's image downloads are allowed until the first-party plugins spec's Phase 9). MCP talks to servers the operator configured, through its SDK's transports, and is not a caller. Grep-tests hold the first two.

## Child processes

**A process the server starts gets its environment from `childProcessEnv`** (`lib/process/child-env.ts`): the server's environment less the variables in `CHILD_ENV_WITHHELD_KEYS`, with the caller's additions laid over it. That covers a terminal's shell (`pty-manager.ts`) and every `child_process` call (`zip`, `unzip`, `ps`, the file browser). The background-job fork in `processor-host.ts` is the one exception. Never pass `process.env` (or a spread of it) to a child. A grep-test (`__tests__/unit/lib/process/child-env-chokepoint.test.ts`) fails on a module that starts a process without it.
