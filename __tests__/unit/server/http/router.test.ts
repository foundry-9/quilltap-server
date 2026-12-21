/**
 * The API router (server/http/router.ts) over rows built here: matching,
 * method dispatch, HEAD from GET, 404, 405 with `Allow`, and lazy loading
 * (docs/developer/features/v5-0-server.md §5.2).
 */

import { compileRoutePattern } from '@/lib/api/contract/route-pattern'
import { createRouter, type RouteHandlerContext, type RouteRow } from '@/server/http/router'

function row(pattern: string, load: () => Promise<unknown>): RouteRow {
  return { pattern, file: `app${pattern}/route.ts`, segments: compileRoutePattern(pattern), load }
}

const get = jest.fn(async (_request: Request, context: RouteHandlerContext) =>
  Response.json({ params: await context.params }, { headers: { 'X-From': 'get' } }),
)
const post = jest.fn(async () => new Response('posted', { status: 201 }))
const itemLoad = jest.fn(async () => ({ GET: get, POST: post, unrelated: 'not a method' }))
const restGet = jest.fn(async (_request: Request, context: RouteHandlerContext) => Response.json(await context.params))

const rows: RouteRow[] = [
  row('/api/v1/things/[id]', itemLoad),
  row('/api/v1/things/special', async () => ({ DELETE: async () => new Response(null, { status: 204 }) })),
  row('/api/files/[...path]', async () => ({ GET: restGet })),
]

function request(method: string, path: string): Request {
  return new Request(`http://localhost:3000${path}`, { method })
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('createRouter', () => {
  it('calls the export named for the method with the params as a promise', async () => {
    const router = createRouter(rows)
    const res = await router.handle(request('GET', '/api/v1/things/a%20b?x=1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ params: { id: 'a b' } })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0].url).toBe('http://localhost:3000/api/v1/things/a%20b?x=1')
  })

  it('fills a catch-all with every remaining segment', async () => {
    const res = await createRouter(rows).handle(request('GET', '/api/files/a/b/c.txt'))
    expect(await res.json()).toEqual({ path: ['a', 'b', 'c.txt'] })
  })

  it('prefers a static segment over a dynamic one', async () => {
    const res = await createRouter(rows).handle(request('DELETE', '/api/v1/things/special'))
    expect(res.status).toBe(204)
    expect(itemLoad).not.toHaveBeenCalled()
  })

  it('answers HEAD from GET with the body dropped and the head kept', async () => {
    const res = await createRouter(rows).handle(request('HEAD', '/api/v1/things/abc'))
    expect(get).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-from')).toBe('get')
    expect(res.body).toBeNull()
  })

  it('answers 405 with Allow when the module has no export for the method', async () => {
    const res = await createRouter(rows).handle(request('PUT', '/api/v1/things/abc'))
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS, POST')
    expect(res.body).toBeNull()
    expect(get).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('answers 404 with the one error body when no row matches', async () => {
    const res = await createRouter(rows).handle(request('GET', '/api/v1/nothing/here'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
    expect(itemLoad).not.toHaveBeenCalled()
  })

  it('answers 400 when a path segment does not decode', async () => {
    const res = await createRouter(rows).handle(request('GET', '/api/v1/things/%E0%A4%A'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'The request path is not valid percent-encoding.' })
  })

  it('loads a module on first use and keeps it', async () => {
    const router = createRouter(rows)
    expect(itemLoad).not.toHaveBeenCalled()
    await router.handle(request('GET', '/api/v1/things/a'))
    await router.handle(request('POST', '/api/v1/things/b'))
    await router.handle(request('GET', '/api/v1/things/c'))
    expect(itemLoad).toHaveBeenCalledTimes(1)
  })

  it('tries a failed load again on the next request', async () => {
    const load = jest
      .fn<Promise<unknown>, []>()
      .mockRejectedValueOnce(new Error('native module missing'))
      .mockResolvedValueOnce({ GET: async () => new Response('ok') })
    const router = createRouter([row('/api/flaky', load)])
    await expect(router.handle(request('GET', '/api/flaky'))).rejects.toThrow('native module missing')
    const res = await router.handle(request('GET', '/api/flaky'))
    expect(await res.text()).toBe('ok')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('refuses an export that answers with something other than a Response', async () => {
    const router = createRouter([row('/api/odd', async () => ({ GET: async () => ({ not: 'a response' }) }))])
    await expect(router.handle(request('GET', '/api/odd'))).rejects.toThrow('returned no Response')
  })

  it('matches a path to its row without loading it', () => {
    const router = createRouter(rows)
    expect(router.match('/api/v1/things/x')).toEqual({ row: rows[0], params: { id: 'x' } })
    expect(router.match('/api/v1')).toBeNull()
    expect(itemLoad).not.toHaveBeenCalled()
  })
})
