# Release checklist: API Endpoint Standard

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Every API endpoint must adhere to the `/api/v{version}/{entityname}` standard (currently `/api/v1/{entityname}`), using the `?action=` dispatch pattern. The **only** non-versioned exceptions are:

- `/api/health`
- `/api/plugin-routes/[...path]`
- `/api/themes/*`

## Audit (read-only)

1. List every API route and flag anything outside `/api/v1/` that isn't a sanctioned exception:
   ```bash
   find server/routes -name 'route.ts' | sort
   ```
   ```bash
   # Non-v1 routes (should only be the three exceptions):
   find server/routes -name 'route.ts' | grep -vE 'server/routes/v1/|server/routes/health|server/routes/plugin-routes|server/routes/themes/'
   ```
2. For each **new or changed** route since the last release (every route with `--whole-tree`), confirm it:
   - Lives under `/api/v1/` with the collection/item/system shape from [api-and-security.md](../../docs/developer/rules/api-and-security.md).
   - Uses `createContextHandler` / `withContext` from `@/lib/api/middleware`.
   - Uses `withActionDispatch` / `withCollectionActionDispatch` / `dispatchAction` for non-CRUD verbs via `?action=` rather than per-action route segments, and never reads `getActionParam` / `searchParams.get('action')` by hand — an unknown action must be a 400, never a fall-through to the default CRUD verb.
   - Uses response helpers from `@/lib/api/responses` (`successResponse`, `badRequest`, `notFound`, …).
   - Takes a web-standard `Request`, answers a `Response` and awaits its `params`.
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'server/routes/**' | sort -u
   ```
3. Cross-check against [API.md](../../docs/developer/API.md). List routes that are missing from it or described wrongly; the **docs** step brings the file up to date.

## Fix

1. Fix each violation. Remember the UI-route renames don't move the API paths — characters/chats/projects APIs stay at `/api/v1/characters`, `/api/v1/chats`, `/api/v1/projects`.
2. Run `npx tsc` and the tests for the routes you touched.

## Report

Confirm the non-v1 route list contains only the three sanctioned exceptions. For each new/changed route, mark **COMPLIANT** or **VIOLATION** (`file:line`, and the fix proposed or applied). List the API.md drift for the docs step.
