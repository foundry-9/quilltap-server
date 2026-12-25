/**
 * Every row of the contract registry, run through the server's router over
 * the generated route table, reaches the route file and the export the
 * registry names (docs/developer/features/v5-0-server.md §6, V2).
 *
 * The registry's path for a route is its directory under `server/routes/` without the `/api`, so the file
 * a request to it must reach is that directory's `route.ts`. Each path is requested
 * with every parameter filled (`[id]` → `x`, `[...path]` → `x/y`), and the
 * module that row loads must export a function for each verb the registry
 * declares. The table also holds the three route families the registry does
 * not; each of those is matched here too.
 */

import { API, type ApiPath } from '@/lib/api/contract'
import { ROUTE_TABLE } from '@/server/http/route-table.generated'
import { createRouter } from '@/server/http/router'

// The markdown renderer imports `unified`, which is ES-module only and which
// Jest's CommonJS runtime cannot require; the chat and message routes reach it
// at load. Nothing here renders, so a stand-in is enough.
jest.mock('@/lib/services/markdown-renderer.service', () => ({
  canPreRenderMessage: jest.fn(() => false),
  renderMarkdownToHtml: jest.fn(async (content: string) => content),
}))

/** A concrete URL for a pattern: each dynamic segment filled. */
function concrete(pattern: string): string {
  return pattern
    .split('/')
    .map((part) => {
      if (part.startsWith('[[...') || part.startsWith('[...')) return 'x/y'
      if (part.startsWith('[')) return 'x'
      return part
    })
    .join('/')
}

const router = createRouter(ROUTE_TABLE)
const registryRows = (Object.keys(API) as ApiPath[]).flatMap((path) =>
  Object.keys(API[path]).map((verb) => ({ path, verb })),
)

describe('the router over the generated route table', () => {
  it('has a row for every registry route', () => {
    expect(registryRows.length).toBeGreaterThan(300)
    const patterns = new Set(ROUTE_TABLE.map((r) => r.pattern))
    const missing = Object.keys(API).filter((path) => !patterns.has(path))
    expect(missing).toEqual([])
  })

  it('reaches the module and export the registry names, for every registry row', async () => {
    const wrong: string[] = []
    for (const { path, verb } of registryRows) {
      const url = concrete(path)
      const found = router.match(url)
      if (!found) {
        wrong.push(`${verb} ${url}: no row`)
        continue
      }
      const expected = `server/routes${path.replace(/^\/api/, '')}/route.ts`
      if (found.row.file !== expected) {
        wrong.push(`${verb} ${url}: reached ${found.row.file}, expected ${expected}`)
        continue
      }
      const mod = await router.load(found.row)
      if (typeof mod[verb] !== 'function') wrong.push(`${verb} ${url}: ${found.row.file} has no ${verb} export`)
    }
    expect(wrong).toEqual([])
  })

  it('matches the route families outside the registry', () => {
    expect(router.match('/api/plugin-routes/some-plugin/hook')?.row.file).toBe('server/routes/plugin-routes/[...path]/route.ts')
    expect(router.match('/api/themes/fonts/a/b.woff2')?.row.file).toBe('server/routes/themes/fonts/[...path]/route.ts')
    expect(router.match('/api/themes/assets/a/b.svg')?.row.file).toBe('server/routes/themes/assets/[...path]/route.ts')
  })
})
