# 5.0 spec 1 — The server leaves Next.js

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). Not started. Part of the [5.0 set](v5-0.md); run by [the runbook](v5-0-runbook.md).

Today a custom `http` server (`server.ts`) answers two WebSocket paths itself and hands every other request to Next.js, which runs the 173 API routes, calls start-up through `instrumentation.ts`, applies the origin gate through `proxy.ts`, and renders the React pages. When this spec is done, that server answers every `/api` request itself, runs start-up itself, and is built and dev-run by Vite. Next.js is still loaded, to render the React pages and nothing else, until [spec 4](v5-0-cutover.md) deletes it.

## 1. What is wanted

- Every `/api/**` request is answered by a router of ours over the route files, with web-standard `Request` and `Response`.
- The API's URLs, bodies, status codes, headers and streaming behaviour do not change. A client cannot tell.
- Start-up is called by the server, in today's order.
- One module graph for the listener, the routes, start-up and both WebSocket handlers.
- `npm run dev` runs that server through Vite and reloads changed server modules without restarting the process or losing its handles.
- `vite build` produces the production server and the job child.
- The tarball still starts as `node server.js` from its root, and the desktop shell and the CLI need no change.
- The React app keeps working throughout.

## 2. Out of scope

- The Angular app (spec 2) and the deletion of React and Next (spec 4).
- Any change to a route's behaviour, the contract registry's content, the database or the job child's protocol.
- Vitest (D5).
- Removing `processSingleton` or the hand-rolled `globalThis` pins. They become load-bearing for the dev reload (§5.6) and stay.
- A CORS policy. None is sent today and none is added.

## 3. Known state

Verified by the survey of 2026-12-21 unless marked *traced*.

- **Wrappers.** `lib/api/middleware/` has `createContextHandler`, `createContextParamsHandler<P>`, `createContextFreeHandler`, `withContext`, `withContextParams`, and the action dispatchers in `actions.ts`. All are typed `(request: NextRequest, …) => Promise<NextResponse>`. `createContextParamsHandler` returns `(request, { params: Promise<P> })`. Order inside a wrapper: `refuseUndeclaredAction`, then `buildRequestContext` (readiness, session, repositories), with errors mapped by `handleRouteError`.
- **Route files.** 173 `route.ts` under `app/api`, plus 105 handler, action and shared files. 12 route files use no wrapper; 6 write the `params: Promise<…>` signature by hand. Method exports: GET 114, POST 78, DELETE 35, PUT 23, PATCH 10, OPTIONS 1.
- **Outside `/api/v1`:** `/api/health`, `/api/plugin-routes/[...path]`, `/api/themes/fonts/[...path]`, `/api/themes/assets/[...path]`. The contract registry covers `/api/v1/**` and `/api/health` only.
- **Next-only request features in use:** `request.nextUrl` in 52 files. `NextResponse.json` in 52, `new NextResponse(` in 22. `revalidatePath('/')` once (`characters/[id]/handlers/put.ts`). 21 route segment exports (`dynamic`, `revalidate`, `maxDuration`) in 15 files.
- **Streaming.** Server-sent events are a `ReadableStream` in a response with `Content-Type: text/event-stream` (`sseStreamResponse` in `lib/services/chat-message/request-helpers.ts`, `lib/progress/operation-progress-sse.ts`, `lib/api/agent-run-stream.ts`, `lib/system-tools/ai-import.ts`, and the Brahma, Calliope, help-chat and message routes). 16 operations are declared `returns: 'sse'`.
- **Client abort.** `request.signal` is read in `app/api/v1/scenario-builder/route.ts`, `lib/wardrobe/routes/design-from-instructions.ts`, `lib/progress/operation-progress-sse.ts` and `lib/atlas/routes/lore-draft.ts`.
- **Large bodies.** `system/restore?action=upload` reads `request.body.getReader()` to a temp file. 16 files call `.formData()`.
- **Stored bytes.** `lib/api/serve-stored-bytes.ts` sets its own `Content-Security-Policy` and caching headers. `next.config.js` excludes five path families from the page policy by regex, because a Next config header overrides a route's header of the same name.
- **`proxy.ts`** calls `checkRequestOrigin` (`lib/api/request-origin.ts`) with `requireSameOrigin` for `/api/`, answers 403 JSON on failure and 204 to an `/api` OPTIONS.
- **`instrumentation.ts`** awaits `runServerStartup()` (`lib/startup/run-phases.ts`) behind `NEXT_RUNTIME === 'nodejs'`. `app/api/v1/system/unlock/route.ts` imports it and calls `register()` again.
- **`server.ts`** creates the listener, registers the shutdown drain, calls `next({ dev, hostname, port, httpServer })`, and dispatches upgrades for `/api/v1/terminals/[id]/stream` and `/api/v1/system/realtime/stream` to lazily imported handler modules, which authenticate through `lib/realtime/upgrade-auth.ts`.
- **Production build.** `scripts/build-standalone-overlay.mjs` runs esbuild four times (CommonJS, `--packages=external` for the server and WebSocket bundles; the job child fully bundled with a native externals list). `scripts/standalone-server-bootstrap.js` becomes the tarball's `server.js`. `scripts/build-standalone-tarball.mjs` assembles `.next/standalone`, the overlay, `.next/static`, `public/` and `plugins/dist`, strips native binaries, and runs `scripts/assert-standalone-portable.mjs`.
- **Paths relative to the working directory:** the plugin loader (`lib/cli-core/plugins/load-module.ts`), the job child's location (`lib/background-jobs/host/processor-host.ts`), `help/` (`lib/help/help-doc-sync.ts`), `themes/bundled` (`lib/paths.ts`), `first-startup/`, and five smaller readers.
- **CommonJS constructs in `lib/`:** 8 bare `require(` calls in `lib/database/backends/sqlite/client.ts`, `instance-lock.ts`, `lib/background-jobs/host/job-dispatcher.ts`, `lib/repositories/locator.ts`, `lib/logger.ts`, `lib/cli-core/plugins/load-module.ts` and `lib/startup/version-guard.ts`; one `__dirname`; one `import.meta` (`lib/cli-core/plugins/templates/index.ts`).
- **Tests.** 140 tests import route modules from `@/app/api/…`; 89 mock or import `next/server`; `jest.setup.ts` mocks `next/server` with a `MockNextResponse`. Gates that assume Next: `registry-completeness.test.ts` (walks `app/api/**/route.ts`), `instrumentation-edge-safety.test.ts`, `runtime-chokepoint.test.ts`, `next-config-font-externals.test.ts`, `next-config-pdf-externals.test.ts`, `child-bundle-import-meta.test.ts`, `error-body-chokepoint.test.ts` (greps `NextResponse.json({ error`), `layering.test.ts` and `fs-boundary-chokepoint.test.ts` (walk `app/`).
- **Vite 8** (checked in its documentation the same day): Rolldown is the bundler; `build.rollupOptions` is renamed `build.rolldownOptions`; the Environment API is a release candidate; a non-client environment runs in-process through `server.environments.<name>.runner.import()`; `vite build --app` builds every environment; dependencies in `node_modules` are external to a server build by default and `resolve.noExternal` bundles them; a `require` of an external is kept as `require`. *Traced, not run:* how the module runner treats `createRequire`, native addons and `Module._resolveFilename`. V5's first step is a spike on exactly that.

## 4. Problems this removes

1. Two bundlers (webpack for production, Turbopack for development) and a rule against the second in production (bug 90).
2. Server modules evaluated once per route bundle, once for instrumentation and once for each WebSocket bundle, which is why a registry filled in one copy was empty in another.
3. An Edge build of `instrumentation.ts`, guarded by a literal the bundler must see.
4. A security header set by configuration that a route cannot override, worked around with a regular expression of five path families.
5. A 10 GB proxy body limit to stop Next buffering a restore upload.
6. `next/jest`, whose SWC path rewriting a module-mapper regex depends on.
7. `'unsafe-eval'` in the page's content security policy, there because Next's development runtime needs it.

## 5. Design

### 5.1 Where things live

```text
server/main.ts                 the composition root: lifecycle handlers, bind address, listener, start-up, upgrades
server/app.ts                  handleRequest(request): origin gate → headers → router → compression
server/http/router.ts          match a path and method to a route module
server/http/route-table.generated.ts
server/http/node-bridge.ts     Node http ↔ Request/Response (wraps @hono/node-server's request listener)
server/http/security-headers.ts
server/http/compression.ts
server/http/pages.ts           what answers a request that is not /api: Next (until C3), then static files
server/routes/**               today's app/api/**, moved with git mv
server/externals.json          what the production bundle keeps external, and why
server/dev.ts                  the dev entry: creates the Vite server and imports server/main.ts through it
vite.config.ts                 two environments: server, jobChild
```

`server/routes/` keeps the tree under `app/api` unchanged, so `server/routes/v1/characters/[id]/route.ts` answers `/api/v1/characters/[id]`. The path rule in `architecture/layers.json` that puts `app/api/` in the api layer moves to `server/routes/`; `server/http/` and `server/app.ts` are api; `server/main.ts` and `server/dev.ts` are outside the map, as `server.ts` is today.

### 5.2 The router

- **The table is generated.** `scripts/generate-route-table.ts` walks `server/routes/**/route.ts` and writes `server/http/route-table.generated.ts`: one row per file with its URL pattern, its segments, and `load: () => import('../routes/…/route')`. `--check` runs in `npm run lint`. A generated file of plain imports works unchanged under Vite, tsx, Jest and the type-checker; `import.meta.glob` would not. **No Vite-only syntax (`import.meta.glob`, `?raw`, `?url`) appears in `lib/` or `server/`**, and a grep-test holds that, because Jest and the CLI's generated bundles read the same source.
- **Matching has one implementation.** The segment comparison inside `matchRoute()` (`lib/api/contract/index.ts`) moves to a function both the registry and the router call, with the precedence it has today: static, then dynamic, then rest, then optional rest. The router adds the three route families the registry does not hold.
- **Routes load on first use.** `load()` is called when a path first matches and its promise is kept. `/api/health` therefore still answers when a native module fails to load, as it does today through its own dynamic imports.
- **Method dispatch.** The module's export named for the method is called as `(request, { params: Promise.resolve(params) })`, which is the shape every wrapper and the six hand-written routes already take. No export for the method answers 405 with an `Allow` header; today Next does the same. `HEAD` is answered from `GET` with the body dropped.
- **Not found.** An `/api` path that matches no row answers 404 with the one error body (`errorResponse`).

### 5.3 Handlers become web-standard

A codemod (`scripts/codemods/next-server-to-web.ts`, deleted when the phase lands) rewrites, in `app/api/**`, `lib/**` and the tests:

| From | To |
|---|---|
| `NextRequest` | `Request` |
| `NextResponse.json(body, init)` | `Response.json(body, init)` |
| `new NextResponse(body, init)` | `new Response(body, init)` |
| `NextResponse<T>` as a return type | `ApiResponse<T>` |
| `request.nextUrl.searchParams` / `.pathname` | `requestUrl(request).searchParams` / `.pathname` |

- `ApiResponse<T>` is `Response & { readonly __body?: T }`, declared in `lib/api/responses.ts`, so the typed dispatch that makes a missing registry action a compile error keeps working.
- `requestUrl(request)` is one function in `lib/api/request-url.ts` that returns a `URL` and caches it on a `WeakMap` keyed by the request. A grep-test fails on `.nextUrl` and on `from 'next/server'` anywhere outside `proxy.ts` until that file goes in V3.
- This phase runs **under Next**, which accepts a handler that takes a `Request` and returns a `Response`. It changes no behaviour and is proven by the existing tests.
- The 21 route segment exports and the `revalidatePath` call are deleted. `maxDuration` had no effect in a self-hosted server.
- **Plugin route handlers** receive a `Request` and return a `Response`. `NextRequest` is a subclass of `Request`, so a handler that used only standard members is unaffected; one that read `request.nextUrl` breaks. The SDK declares no route handler type and no bundled plugin declares a route, so `CONTRACT_VERSION` stays 1. `docs/developer/PLUGIN_MANIFEST.md` and the changelog say what a handler receives.

### 5.4 The bridge

`server/http/node-bridge.ts` is the only file that imports `@hono/node-server`. It turns `(IncomingMessage, ServerResponse)` into a call of `handleRequest(request): Promise<Response>` and writes the response back. *Traced:* the package exports `getRequestListener(fetchCallback, options)`; confirm the export and its options in V2's first step.

What the bridge must do, each pinned by a test in `__tests__/integration/server/node-bridge.test.ts` against a real listener on an ephemeral port:

1. **A streamed body is written as it is produced.** The first server-sent frame reaches the client before the stream ends, with no `Content-Length` and no buffering.
2. **A client that goes away aborts `request.signal`** before the response has finished, and the response stream is cancelled.
3. **A request body streams.** A 2 GB upload read with `getReader()` holds memory flat.
4. **`formData()` parses a multipart upload** with a file part.
5. **Back-pressure holds.** A slow reader does not make the server buffer a fast stream without bound.
6. **Globals are untouched.** The package's option to replace the global `Request` and `Response` with its own lightweight classes is off, so `instanceof Response` and `Response.json` mean what they mean in Node.
7. A handler that throws after the head is sent ends the connection; one that throws before answers 500 with the one error body.
8. `204` and `304` carry no body; `HEAD` carries none.

No body size limit is added: none applies to the API today except the 10 GB proxy limit this removes. `guardRequestBodyParsers` stays.

### 5.5 What wraps every request

`handleRequest` in `server/app.ts`, in this order:

1. **The origin gate.** `checkRequestOrigin` with `requireSameOrigin` for `/api/` paths, for every request, pages included. A failure is the 403 JSON `proxy.ts` sends today, logged through the logger and not `console.warn`. An `/api` `OPTIONS` answers 204.
2. **The router** for `/api/**`; `server/http/pages.ts` for everything else.
3. **Security headers**, added by `security-headers.ts` to the response **only where the response has not set the header itself**. That one rule replaces the path regex: `serveStoredBytes` sets its own policy and keeps it. The seven static headers and the page policy are today's, byte for byte. The policy keeps `'unsafe-eval'` until spec 4 C3, because Next's pages still need it.
4. **Compression**, by `compression.ts`: gzip or Brotli for a response whose type is `application/json` or `text/*`, whose body is at least 1,024 bytes, and whose client accepts it. Never `text/event-stream`, never a response that already has a `Content-Encoding`, never a stored-bytes response.

For pages, until C3, `pages.ts` sets the same headers on the Node response and then calls Next's request handler. `next.config.js` loses `headers()`, `redirects()` stays, and `experimental.proxyClientMaxBodySize` goes with `proxy.ts`.

### 5.6 Start-up, unlock and the WebSockets

- `server/main.ts` installs the lifecycle handlers, decides the bind address, creates the listener and calls `runServerStartup()`. **The order of "listen" and "start-up" is today's.** V4's first step reads it off a boot of `HEAD` (does the listener accept before `register()` resolves, and what does a request get in between?) and writes the finding into §9; the phase reproduces it, and the existing start-up trace test holds the phase order.
- The unlock route calls `runServerStartup()` from `lib/startup/run-phases.ts` directly.
- `instrumentation.ts` and `proxy.ts` are deleted. The `NEXT_RUNTIME` literal and the `NEXT_PHASE` checks in `lib/env.ts` and `lib/startup/phases/server.ts` go; `instrumentation-edge-safety.test.ts` is deleted and `runtime-chokepoint.test.ts` loses its exception.
- The two WebSocket handlers are imported from `server/main.ts` like any other module. They are no longer separate bundles, so `lib/realtime/bus.ts` and `lib/terminal/pty-manager.ts` share one copy with the routes that publish to them.
- Next's own upgrade listener (its development reload socket) keeps receiving any upgrade the two patterns do not claim, until C3.

### 5.7 Development

**The contract**, which the mechanism must meet:

1. One Node process serves the API, the pages and the WebSockets on one port.
2. The listener, the WebSocket server, the lifecycle handlers, start-up and every handle (database, instance lock, job child, terminals, watchers) are created once per process.
3. A saved change to a route or a `lib/` module is served by the next request, with the process and its handles intact.
4. A saved change to `server/main.ts`, `server/dev.ts`, `vite.config.ts` or `server/externals.json` restarts the process.
5. The job child is forked from TypeScript source and restarts when the code it loaded changes, as it does today.

**The mechanism.** `server/dev.ts` is run by `tsx`. It creates a Vite server in middleware mode with `appType: 'custom'`, no browser client and its own WebSocket off, and a `server` environment. It imports `server/main.ts` through `environments.server.runner.import()` once and starts it. `main.ts` reaches the request path only through a function that imports `server/app.ts` through the runner on each request; the runner returns the cached module until Vite invalidates it. State that must survive a re-evaluated module is held by `processSingleton`, which is what it was built for; the rule in `platform.md` is reworded from "Next may evaluate a module several times" to "the dev server re-evaluates a changed module, and the job child and tests load their own copies".

**The fallback.** If the spike (V5 step 1) finds the module runner cannot load the plugin loader's `createRequire` and `Module._resolveFilename` path, a native addon, or the lazy route imports correctly, development becomes `vite build --watch` for both environments plus a supervisor that restarts the server when the build changes. That meets every point of the contract except 3, at the cost of a restart of a second or two per save. The choice is recorded in §9. Either way `npm run dev` is one command.

The job child is forked with `execArgv: ['--import', 'tsx']` stated outright in development, and from `dist/server/child-entry.mjs` in production. `processor-host.ts` takes the path from one function, `jobChildEntry()`, with no existence probing.

### 5.8 The production build

- `vite build --app` builds two environments to `dist/server/`: `server` (entry `server/main.ts`, output `main.mjs`) and `jobChild` (entry `lib/background-jobs/child/child-entry.ts`, output `child-entry.mjs`). ES modules, not minified, with source maps.
- **Everything pure JavaScript is bundled; the external list is one file.** `server/externals.json` holds each package kept external and the reason: the native modules (`better-sqlite3`, `sharp` and `@img/*`, `node-pty`, `@napi-rs/canvas` and `@napi-rs/*`), packages that locate their own files at run time (`pdfjs-dist`, `fontkit` and its dependency closure, `wawoff2`), and packages the plugin loader lends to plugins from disk (`zod`, `openai`). `vite.config.ts`, the tarball script, the Dockerfile's production install and `assert-standalone-portable.mjs` all read it. A test fails when a `fontkit` or `pdfjs-dist` update changes the closure, replacing the two `next-config-*-externals` tests.
- The 8 `require(` sites and the one `__dirname` are settled in this phase: a native `require` of an external goes through one `nodeRequire` (`createRequire(import.meta.url)`) in `lib/utils/node-require.ts`; `__non_webpack_require__`, `types/webpack.d.ts` and the `turbopackIgnore` comments go. `child-bundle-import-meta.test.ts` is rewritten for an ES module child.
- `server.js` at the tarball root stays a small CommonJS bootstrap: force `NODE_ENV=production`, repair node-pty's `spawn-helper`, then `import('./dist/server/main.mjs')`. It no longer sets `__NEXT_PRIVATE_STANDALONE_CONFIG` itself; until C3, `pages.ts` does what Next's standalone server needs.

### 5.9 The package, until cutover

The tarball's contract does not change: `server.js` and `.version` at the root, the root as the working directory, native modules replaceable under `node_modules/`.

Until C3 it holds Next's `.next/standalone` tree for the pages (`next build --webpack` still runs), and beside it `dist/server/`, the external packages with their dependency closures copied from a production install, `plugins/dist`, `help/`, `themes/bundled`, `first-startup/` and `public/`. Next's file tracing no longer supplies the server's dependencies, because Next no longer compiles the routes; `outputFileTracingIncludes` shrinks to what the pages need. `release.yml`, `ci.yml`, `Dockerfile` and `Dockerfile.ci` build the Vite bundle where they ran the overlay.

**The proof is a start, not a file listing.** V6 extracts the tarball to a temp directory with no `node_modules` above it, links native modules the way the CLI does, starts `node server.js` against a fresh data directory, and requires `/api/health` to answer and a first-run setup to complete through the API. That check becomes a CI job.

### 5.10 Jest without `next/jest`

- `@swc/jest` with the repository's own `.swcrc` (TypeScript, the automatic JSX runtime, the `@/` path alias left to `moduleNameMapper`).
- `.css` and image imports map to stubs; `.env` loading, which `next/jest` did, is done by `jest.setup.ts` only if a test is found to rely on it.
- The module-mapper regex for `repositories/locator` is re-proven against `@swc/jest`'s output, which rewrites paths differently; its own test (`locator` shim) is the gate.
- `transformIgnorePatterns` keeps its list of ES-module-only packages.
- The two projects (node, and jsdom for `.tsx`) stay until C3 deletes the React tests.
- `jest.setup.ts` loses the `next/server` mock in V1, since nothing imports it.

## 6. Phases

Each phase is one change that leaves the tree green and the React app working. Flags are the runbook's.

**V1 — Web-standard handlers** (`n`). The codemod of §5.3 over `app/api/**`, `lib/**` and the tests; `ApiResponse<T>`; `requestUrl`; the grep-test; the segment exports and `revalidatePath` deleted; `jest.setup.ts`'s `next/server` mock removed; `error-body-chokepoint.test.ts` re-aimed at `Response.json({ error`. Proof: every existing test passes; a live pass on V4test sends a chat message, uploads a file and opens a terminal.

**V2 — The router and the bridge, not yet wired** (`n`). `server/http/router.ts`, the shared matching function, `generate-route-table.ts` (pointed at `app/api` for now), `node-bridge.ts`, `security-headers.ts`, `compression.ts`, `server/app.ts`, and the bridge tests of §5.4. `@hono/node-server` is added. Nothing calls `handleRequest` yet outside tests. A table-driven test runs every row of the registry through the router and checks it reaches the module and export the registry names.

**V3 — The flip** (`B` for plugin route handlers, `!`). `git mv app/api server/routes`; the 140 tests' imports, `registry-completeness.test.ts`, the layer map, `fs-boundary-chokepoint.test.ts` and knip follow. `server.ts` becomes `server/main.ts` and sends `/api/**` to `handleRequest`; everything else goes to `pages.ts`. `proxy.ts` is deleted; `next.config.js` loses `headers()` and the proxy body limit. Proof: the full API integration suite; a recorded comparison of status, headers and body for one request to each of the 173 routes before and after (a script under `scripts/`, run on V4test, its output attached to the row report and not committed); a streamed chat turn, a stopped turn, a restore upload and both WebSockets on V4test.

**V4 — Start-up moves** (`!`). §5.6. `instrumentation.ts` deleted; the unlock route calls `runServerStartup()`; the `NEXT_*` checks and their tests go. Proof: the start-up trace test; on V4test, a cold start, a start that needs the passphrase, an unlock, and a start with a pending migration each show the same phases in `startup.log` as before.

**V5 — Vite** (`!`). Step 1 is the spike: a throwaway branch proves the module runner on the plugin loader, a native addon, a lazy route and a `processSingleton` across a reload, and the result picks the mechanism or the fallback of §5.7. Then `vite.config.ts`, `server/dev.ts`, `server/externals.json`, the `require` and `__dirname` sites, `jobChildEntry()`, the WebSocket handlers as plain imports, and the npm scripts (`dev`, `build`, `start`). `scripts/build-standalone-overlay.mjs` and esbuild's four invocations are deleted. `.githooks/pre-commit` and `.claude/launch.json` follow. Proof: the dev contract's five points, each demonstrated on V4test; `vite build --app` output starts with `node server.js`.

**V6 — The package** (`H`, `!`). §5.9: the tarball script, the portability assert, the start check as a CI job, `Dockerfile`, `Dockerfile.ci`, `release.yml`, `ci.yml`. Proof: the start check; a Docker image built and started; and **a run in the desktop shell from a locally built tarball, which only the owner can do.**

**V7 — Jest off `next/jest`** (`n`). §5.10. Proof: the same tests pass in the same count; the coverage run completes.

**V8 — Rules and leftovers** (`n`). `docs/developer/rules/platform.md` ("Next.js 16" becomes "The server"; Process-wide state, Runtime role and Start-up phases reworded), `api-and-security.md`, `DEVELOPMENT.md`, `TESTING_GUIDE.md`, `BACKGROUND_JOBS_CHILD.md`, CLAUDE.md's Stack line and "Next.js 16" convention (which now covers pages only, and says so). `module-state-allowlist.json` reasons that named Next are reworded; no entry is removed.

V7 needs only V1. V5 needs V4. V6 needs V5. Spec 2's A1 needs V4.

## 7. Verification

- The gate for every phase: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:integration`.
- Live passes are on V4test only, started with `preview_start` (`quilltap-v4test`). The dev server on port 3000 is never stopped by a phase.
- V3's before-and-after comparison and V6's start check are the two proofs that are new code; both are described where they are used.
- A phase flagged `!` gets a second review from a fresh reader given the phase text and the diff.

## 8. Decisions

**From the owner** ([the index](v5-0.md#decisions)): D2, D3, D4, D5, D6.

**Settled in this spec.** Each stands unless overruled before the phase named.

| Choice | Why | Overrule before |
|---|---|---|
| `app/api` moves to `server/routes` with its tree unchanged | Next must stop compiling the routes; the registry tests and the layer map key on the tree | V3 |
| The route table is a generated file, not `import.meta.glob` | It works in Jest, tsx and the CLI's bundles without Vite | V2 |
| Handlers keep `(request, { params: Promise<P> })` | Every wrapper already takes it; changing it is churn with no gain in 5.0 | V2 |
| A response's own header wins over the default | Removes the path regex and matches what the stored-bytes door needs | V2 |
| Compression is ours and never touches an event stream | Next's `compress` goes away; buffering a stream would break the Salon | V2 |
| No body size limit is added | None applies today; a new one is a behaviour change to file separately | V2 |
| `CONTRACT_VERSION` stays 1 | The SDK declares no route handler type and no bundled plugin has a route | V3 |
| ES module output with a CommonJS `server.js` bootstrap | The tarball's entry name is fixed by the shell's contract; `lib/` has 8 `require` calls to settle | V5 |
| Bundle pure JavaScript; one external list | A small, explicit `node_modules` replaces Next's tracing | V5 |
| The dev fallback is build-and-restart | It meets the contract except in-place reload, with no new mechanism | V5 step 1 |
| `processSingleton` and the `globalThis` pins stay | The dev reload re-evaluates modules; removing them is a later clean-up | — |

## 9. What landed

*Filled in as phases land: the date, the commit, and each departure from the text above with its reason.*

**V1 — Web-standard handlers.** 2026-12-21, `02a85345e`. Departures from the text above:

- **Segment exports: 18, not 21.** `app/api` held 18 (`dynamic` 13, `revalidate` 3, `maxDuration` 2, in 14 files). The other three are in `app/page.tsx` and `app/dashboard/layout.tsx`, which the React freeze forbids touching; they go with Next in spec 4.
- **`ApiResponse` is not used below the api layer.** Four orchestration and domain modules (`lib/progress/operation-progress-sse.ts`, `lib/services/chat-message/regenerate-swipe-stream.ts`, `lib/services/chat-message/request-helpers.ts`, `lib/themes/drafts/serve.ts`) return a plain `Response`: importing `lib/api/responses.ts` would be an upward edge the layering ratchet refuses, and none of them carries a body type.
- **`lib/api/request-url.ts` is on the `core` layer** (a path rule in `architecture/layers.json`, as `lib/api/contract/errors.ts` has), so `lib/image-gen/aesthetic.ts` may call it. Its `WeakMap` is in `architecture/module-state-allowlist.json` as a `memo-cache`.
- **`NextResponse.json<T>(…)` has no web-standard form.** Two sites lost their type argument: `api-keys/route.ts` keeps its check with `satisfies ApiKeyListResponse`; `system/status/route.ts` already annotated its body.
- **Test fakes.** About 75 test files built a request fake with `nextUrl`; they now carry `url`, because `requestUrl` reads `request.url`. A handful of tests that read a mocked response's `.body` read a real `Response` (`await res.json()`, `.text()`, `.arrayBuffer()`) instead, and one `toBeInstanceOf(Array)` became `Array.isArray` (a body parsed by Node's `Response` is built in another realm than the test's).
- **Docs touched beyond the changelog:** `PLUGIN_MANIFEST.md` (a plugin handler receives a `Request`), `TESTING_GUIDE.md` and `rules/api-and-security.md` (names of the removed mock and the re-aimed grep-test).


**V2 — The router and the bridge, not yet wired.** 2026-12-21, `810341c00`. `@hono/node-server` 2.1.13. Departures from the text above:

- **`hono` comes with it.** `@hono/node-server` declares `hono` as a peer and its entry imports `hono/ws` at load (for its WebSocket helper, which the server does not use). npm installs the peer, so `hono` 4.13.27, already in the tree for the MCP SDK, is now a production package too. V5's external list and V6's package must carry both while the bridge is loaded from `node_modules`.
- **The package logs two things through `console`,** not the logger: `console.info` when a client closes the connection while a response is being written, and `console.error` when writing a response fails before its head is sent (it then answers a plain-text 500). Neither can be routed through the logger without patching the package; a handler that throws is caught first by the bridge and answered with `serverError()`.
- **405.** Next answers a missing method with 405, an empty body and no `Allow` header (`autoImplementMethods`), not "the same" as §5.2 says. The router keeps the empty body and adds `Allow`, as §5.2 asks; `Allow` lists the exported methods, `HEAD` when there is a `GET`, and `OPTIONS`, which the origin gate answers.
- **400 for a path segment that is not valid percent-encoding,** as Next's `DecodeError` answers today, with the one error body. A route module whose load fails is forgotten, so the next request tries again; a loaded one is kept.
- **Trailing slash.** Next redirects `/api/x/` to `/api/x` (308); the shared matcher drops empty segments, as `matchRoute` always has, so the router answers `/api/x/` directly. V3's before-and-after comparison will show it.
- **The origin gate covers every path.** `proxy.ts`'s matcher skips `/_next/static` and `/_next/image`; `handleRequest` checks every request, as §5.5 says, so V3's `pages.ts` sees the `Host` check on those too. Security headers and compression are applied to the gate's own 403 and 204 as well as to routed answers.
- **Pages are injected.** `handleRequest(request, { pages, router? })`: V2 has no `pages.ts`, so the caller passes the handler for paths outside `/api/` (V3 passes `pages.ts`'s). `router` defaults to the one over the generated table; tests pass their own. If V3's `pages.ts` writes Next's answer straight to the Node response, the bridge hands `{ incoming, outgoing }` to its callback and honours an `x-hono-already-sent` response header, which is the package's way to say so.
- **Header families that lose their exclusion.** With "a response's own header wins" in place of `next.config.js`'s path regex, a response under `/api/v1/files/`, `/api/v1/mount-points/`, `/api/themes/`, `…/qtap-target` or `/api/v1/system/dynamic-backgrounds` that does not go through `storedBytesHeaders` (the JSON answers) gets the page policy, which it does not today. It has no effect on a JSON body; V3's comparison will show the header.
- **Compression details.** gzip wins when the client weighs it equal to Brotli (a browser's `gzip, deflate, br`), which is what Next's `compress` sent (it never sent Brotli); Brotli runs at quality 4. A compressible response gets `Vary: Accept-Encoding` whether or not it is compressed, as Next's did; `Cache-Control: no-transform`, a `206` and a `Content-Range` are left alone. A stored-bytes response is known by its sandbox policy (`STORED_BYTES_CSP`, `STORED_PDF_CSP`).
- **The layer map.** `__tests__/helpers/layer-map.ts` adds `server` to the mapped roots, and lets `server/http/route-table.generated.ts` (only) import `app/api/` until V3 moves the routes; that exemption goes with the move. ESLint's plugin-SDK door and its `no-restricted-syntax` block (the error-to-message door) cover `server/`. The `utility-chokepoints` and `fs-boundary` grep-tests still walk only their old roots; they gain `server/` when V3 moves the routes there.
- **The registry test mocks the markdown renderer.** It loads every route module; `unified` is ES-module only and Jest's CommonJS runtime cannot require it, so the two routes that reach it at load get a stand-in.
- **Bridge test 3 runs the full 2 GB,** generated from one reused 1 MB buffer: about 0.5 s on a laptop, with peak memory growth near 110 MB against a 512 MB bound.

**V3 — The flip.** 2026-12-21, `dc3a36ba9`. Departures from the text above:

- **The route tests moved too.** `__tests__/unit/app/api/` (148 files) is now `__tests__/unit/server/routes/`, by `git mv`, at the same depth, so their relative imports changed only in the `app/api` segment.
- **Every grep-test that walked `app/` now walks `server/` beside it,** not only `fs-boundary-chokepoint` and `utility-chokepoints`: about sixty tests scanned `app` to reach the routes, and would have lost them. Tests that skipped `app/api/` on purpose (client-only scans: `one-browser`, `client-action-literals`, `client-uuid`) still skip it. `repository-locator.test.ts` counts each route file as an entry of its own, since the router loads each lazily. `check-react-freeze.mjs` keeps its `app/api/` exception, which is what lets this row's renames out of `app/` pass it.
- **The bridge hands the Node request and response to the handler** (`NodeBindings`), and `alreadySent()` answers with the package's `x-hono-already-sent` header: that is how `pages.ts` lets Next write the page. The listener itself is `createAppRequestListener` in `server/app.ts`, so a test can build it with a stand-in for Next; `server/main.ts` only supplies Next's handler once `next()` has made it.
- **Security headers for pages** are set on the Node response before Next runs, so a header Next sets itself replaces ours, as a route's own header does on the API. Next's `compress` stays on for the pages; our compression never sees them.
- **The standalone overlay bundles the server's whole JavaScript graph.** Next traced the routes' packages into `.next/standalone/node_modules` while it compiled them; it no longer does, so `server/main.ts` (routes included) and the two WebSocket handlers are built as the child is, with every pure-JavaScript package inside the bundle and only the child's natives and file-locating packages, `next`, `ws`, `zod` and `openai` (lent to plugins from disk) and `wawoff2` external, each of which Next's tracing or `outputFileTracingIncludes` still ships. `@hono/node-server` and `hono` are bundled, so `outputFileTracingIncludes` needed no entry for them. The bundle is `server/main.js` (not `server-impl.js`), so the handlers it imports as `../lib/…/ws.js` sit where the import finds them; the bootstrap `server.js` requires it, and the tarball script's sentinel follows. V5 replaces all of this.
- **Development no longer reloads API code in place.** `npm run dev` is `tsx server/main.ts`: Next still hot-reloads the pages, but a route or the `lib/` code it loads is read once per process, so a change needs a restart until V5's Vite runner. The routes run in tsx's copy of `lib/` beside Next's (instrumentation's) copy, which the `processSingleton` rule already covers.
- **Docs touched beyond the changelog and this entry:** CLAUDE.md (the Next.js line, the API convention, the freeze line), `rules/platform.md` (the layer notes and the Next.js section, now "Next.js 16 and the server"), `rules/api-and-security.md`, `rules/workflow.md`, `rules/frontend.md`, `rules/data-and-jobs.md`, `rules/README.md`, `API.md` (a bullet on what the server answers), `DEVELOPMENT.md`, `PLUGIN_MANIFEST.md`, `TESTING_GUIDE.md`, `CLI.md`, and path-only edits in four more; `.claude/commands/commit.md` counts `server/` as app source.
- **The unlock route calls `runServerStartup()` directly (§5.6's V4 text, brought forward).** It had called `register()` from `instrumentation.ts`, whose `NEXT_RUNTIME === 'nodejs'` test is true only inside Next's bundles; once the route ran in the server's own copy of `lib/`, an unlock after a start that stopped at the passphrase accepted the passphrase and ran nothing. The route's copy runs start-up as the route bundle's copy did before: `startupState`, `startupProgress`, the plugin registries and the job host are process-wide, and the per-copy entries in `module-state-allowlist.json` are all filled lazily, not by start-up. `instrumentation.ts` and the boot-time call through it stay for V4. `unlock-teardown.test.ts` mocks `runServerStartup` instead of `@/instrumentation`, and `no-instrumentation-import.test.ts` fails if anything under `server/` imports `instrumentation.ts`.
- **The `.env*` files load before `lib/`.** `server/main.ts` imported the logger and `server/app.ts` before `next()` loaded the env files, so the routes' copy of the logger ignored `.env.local` (`LOG_OUTPUT`, `LOG_LEVEL`). `server/load-env.ts`, the first import of `server/main.ts`, calls Next's own loader (`loadEnvConfig` from `@next/env`, now a declared dependency pinned to Next's range) with Next's precedence; a real variable is never replaced, and Next's later call finds the files loaded and adds nothing. tsx and esbuild both evaluate a first-listed import first (checked with a two-file tsx run and in the bundle's output order).
- **One more grep-test walks `server/`** (`dangerous-chat-exception`, and `navigation/single-source` and `toast-stacking` for completeness). The check was every test file that named `app` or `app/api` as a path at 810341c00, then which of them name `server` now; the rest read `app/styles`, use a temporary directory named `app`, walk `MAPPED_ROOTS` (which has `server`), or mention `app/` only in a comment.
- **`check-react-freeze.mjs` keeps its `app/api/` exception**, though nothing lives there now: the commit that lands V3 shows every route renamed out of `app/api/`, and the last-commit half of the check would fail on it without the exception. It goes in the row after V3.
- **Two React files still name `app/api/` in a comment** (`app/salon/[id]/whisper-visibility.ts`, `components/settings/chat-settings/hooks/useChatSettings.ts`). The freeze forbids touching them for a comment; they go with React in spec 4.

**V4 — Start-up moves.** 2026-12-21, the commit ending `(V4)`.

**The order found on `HEAD` (§5.6's first step).** Read off a development boot of `dc3a36ba9` against a scratch instance. `server/main.ts` awaited `app.prepare()` and then called `listen`; Next awaits `register()` inside `prepare()` (`NextNodeServer.prepareImpl` runs `runInstrumentationHookIfAvailable` after the rest of its preparation), and `register()` awaited `runServerStartup()`. Every start-up phase, through `mark-ready` and the start of the last, `track-background-settling`, was logged before "Quilltap server listening". So **the listener did not accept until start-up had resolved, and no request arrived in between.** On an instance with a passphrase, start-up returns at `locked-mode-gate` (`halt`), the listener then opens, API requests get 423 and the page shows the passphrase prompt, and the unlock route runs start-up again with the listener open. V4 keeps that order: **start-up resolves (or stops at `locked`) before `listen`.** After listening, the same boot logged `connect-databases` and `load-plugins` starting: those are not a second server start-up but the job child's own two phases (`lib/startup/phases/child.ts`, logged by `jobs:child:startup` in the forked child, which the first enqueued job starts). They stay after V4, in their own process; nothing in the server's copy of `lib/` runs start-up a second time.

Departures and choices:

- **Where start-up sits.** `server/start.ts` holds the order as one function over its steps (`startServer`): `app.prepare()`, then `runServerStartup()`, then the two upgrade paths, then `listen`, each after the one before has finished. Start-up stays after `prepare()`, where `register()` ran; the lifecycle handlers, the bind address decision, the HTTP drain and `next()` come first in `server/main.ts`, as before. A start-up that must not serve still leaves the same way: a failed migration or database encryption exits from inside its phase (`exit-after-failed-startup.ts`, so `startServer` never returns), and a `'propagate'` phase's throw rejects `runServerStartup()`, which `main().catch` turns into `tearDownAndExit('server failed to start')`, as a rejected `register()` did through `prepare()`. Two small differences: the error no longer carries Next's prefix "An error occurred while loading instrumentation hook:", and in development Next registers its own `unhandledRejection` and `uncaughtException` loggers at the end of `prepare()`, which is now before start-up instead of after it (they log only; ours decide).
- **`runServerStartup()` resolves with the run's outcome** (`completed`, `halted`, `failed`), which `startServer` logs at debug. The unlock route ignores it.
- **The log context is renamed.** Start-up's own lines and the runner's phase errors carried `context: 'instrumentation.register'`; they carry `'startup.server'` (`SERVER_STARTUP_LOG_CONTEXT` in `lib/startup/phases/server.ts`). The phase trace lines keep `'startup.trace'`. The changelog says so. `phase-table.test.ts` passes its own context string to its mocked runs and needed no edit; the frozen phase order is unchanged.
- **`lib/env.ts` keeps its build-phase check.** Next's page build still reaches it: `app/dashboard/layout.tsx` is a server component that calls `getServerSession()` (`lib/auth/session.ts`), which imports the logger, which imports `lib/env.ts`, whose `validateEnv()` runs at module load. During `next build` the `NEXT_PHASE` test skips validation and forces console logging; without it the build would validate the build machine's environment (exiting on a bad `LOG_LEVEL`, for one) and could log to files under `LOG_FILE_PATH`. The check, and its `NEXT_RUNTIME` clause (which Next's bundles fold to false and which matches no process of ours), go with Next in spec 4. The `NEXT_PHASE` tests in `materialize-cloud-files` and `provision-db-key` and the `runtime: process.env.NEXT_RUNTIME` log field are gone: nothing runs start-up during a build any more (Next itself never called `register()` in `phase-production-build`).
- **The pages' copy of `lib/` no longer has start-up run in it.** Start-up ran in Next's server compilation, through `instrumentation.ts`; it now runs in the server's copy with the routes. The pages' only server-side work is the redirect helpers and `app/dashboard/layout.tsx`'s session lookup, which reaches the database through the repository factory, lazily, as every API route in the server's copy did at V3 while start-up ran in Next's. Start-up's state (`startupState`, `startupProgress`, the plugin registries, the job host) is process-wide.
- **The WebSocket handlers stay lazy.** `server/main.ts` imports `../lib/terminal/ws` and `../lib/realtime/ws` with `import()` on the first upgrade, without the `.js` suffix, as part of its module graph; esbuild bundles both into `server/main.js` and the overlay's two extra esbuild runs are gone. Lazy because the terminal handler reaches the PTY manager and the repository factory, which nothing may load before start-up has provisioned the database key. The upgrade paths are attached after start-up and before `listen`; Next's own listener still attaches on the first page request and takes every upgrade the two anchored patterns leave.
- **`next.config.js` is unchanged.** It has no `instrumentationHook` flag, and no external or tracing entry existed for `instrumentation.ts` alone; the pages still need `serverExternalPackages` (the dashboard layout reaches `better-sqlite3`).
- **`check-react-freeze.mjs` keeps its `app/api/` exception.** The last-commit half judges `HEAD` against its parent, and until V4 lands `HEAD` is V3's commit, which renames 278 `app/api/**` files away with no new drift row; without the exception `npm run lint` fails on this row's tree. It can go in the row after V4.
- **Tests.** `instrumentation-edge-safety.test.ts` is deleted. `no-instrumentation-import.test.ts` becomes `__tests__/unit/server/startup-callers.test.ts`: only `server/main.ts` and the unlock route reach `runServerStartup`, `server/main.ts` runs it in the start sequence that holds its only `listen`, the unlock route's call is kept, and there is no root `instrumentation.*` file for Next to call. New `__tests__/unit/server/start.test.ts` holds the order (prepare, then start-up to its end, then upgrades and `listen`; no `listen` when start-up rejects or never returns, or when `prepare()` fails; `listen` after a halted or failed run and after the real runner halts at a locked gate). `runtime-chokepoint.test.ts` loses its `NEXT_RUNTIME` exception. The grep-tests and ESLint blocks that named `instrumentation.ts` as a root drop it (`server/` is already scanned).
- **Docs touched beyond the changelog and this entry:** `rules/platform.md` (layer notes, runtime role, process-wide state, start-up phases, the server section, the gates), `rules/data-and-jobs.md` (the locator's entry points; a new WebSocket handler needs no overlay line), `rules/workflow.md`, `DEVELOPMENT.md`, `DATABASE_ENCRYPTION.md`, `PLUGIN_INITIALIZATION.md`, `DDL.md` (one phrase), `migrations/README.md`.
