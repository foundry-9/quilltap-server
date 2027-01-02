/**
 * Every route answers at `/api/v{version}/{entity}`. The four that do not are
 * named here with the reason; no route is added to them.
 *
 * A file is a route when it is named `route.ts` or exports a handler, so one
 * that is put outside the versions under another name is found as well.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

/** The first segment after the version is a stable name of an entity. */
const VERSIONED = /^server\/routes\/v\d+\/[a-z0-9-]+\//
const HANDLER = /\bexport\s+(?:(?:async\s+)?function|const)\s+(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g

function unversionedRoutes(file: FenceFile): Hit[] {
  if (VERSIONED.test(file.rel)) return []
  const handlers = [...file.code.matchAll(HANDLER)].map((match) => hitAt(file, match.index, match[0].length))
  return handlers.length === 0 && file.rel.endsWith('/route.ts') ? [hitAt(file, 0, 80)] : handlers
}

defineFence({
  name: 'a route outside /api/v{version}/{entity}',
  door: 'a route.ts under server/routes/v1/{entity}/',
  roots: ['server/routes'],
  sees: ['server/routes/health/route.ts', 'server/routes/v1/memories/route.ts'],
  find: unversionedRoutes,
  allowed: {
    'server/routes/health/route.ts': 'asked by Docker and the desktop shell, which know no version',
    'server/routes/plugin-routes/[...path]/route.ts': 'hands the request to the route a plugin declares',
    'server/routes/themes/assets/[...path]/route.ts': 'an address written into the CSS of a theme',
    'server/routes/themes/fonts/[...path]/route.ts': 'an address written into the CSS of a theme',
  },
  catches: [
    'export async function GET(req: Request) { return Response.json({}) }',
    'export const POST = createAuthenticatedHandler(async () => successResponse({}))',
  ],
  passes: ['export const readRange = (req: Request) => req.headers.get("range")'],
})

// The samples of a fence all stand at one path, and this rule is about the path.
it.each([
  ['server/routes/v1/memories/route.ts', 0],
  ['server/routes/v2/chats/[id]/route.ts', 0],
  ['server/routes/v1/route.ts', 1],
  ['server/routes/v1/Chats/route.ts', 1],
  ['server/routes/chats/route.ts', 1],
])('%s: %i found', (rel, found) => {
  const code = "export { handler as GET } from './handler'"
  const file: FenceFile = { rel, text: code, code, ast: () => { throw new Error('not read') } }
  expect(unversionedRoutes(file)).toHaveLength(found)
})
