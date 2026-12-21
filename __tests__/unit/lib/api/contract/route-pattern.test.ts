/**
 * The one matching function (lib/api/contract/route-pattern.ts), which the
 * contract registry's `matchRoute` and the server's router both call
 * (docs/developer/features/v5-0-server.md §5.2).
 */

import {
  bestMatch,
  compileRoutePattern,
  pathSegments,
  RouteParamDecodeError,
  routeParams,
} from '@/lib/api/contract/route-pattern'
import { matchRoute } from '@/lib/api/contract'

const rows = [
  '/api/v1/things/[[...rest]]',
  '/api/v1/things/[...rest]',
  '/api/v1/things/[id]',
  '/api/v1/things/special',
  '/api/v1/things',
].map((pattern) => ({ pattern, segments: compileRoutePattern(pattern) }))

function winner(pathname: string): string | null {
  return bestMatch(rows, pathSegments(pathname))?.pattern ?? null
}

describe('compileRoutePattern', () => {
  it('names each kind of segment and the param it fills', () => {
    expect(compileRoutePattern('/api/[id]/[...path]')).toEqual([
      { kind: 'static', value: 'api' },
      { kind: 'param', name: 'id' },
      { kind: 'rest', name: 'path' },
    ])
    expect(compileRoutePattern('/x/[[...slug]]')).toEqual([
      { kind: 'static', value: 'x' },
      { kind: 'optional-rest', name: 'slug' },
    ])
  })
})

describe('bestMatch precedence', () => {
  it('prefers static, then dynamic, then catch-all, then optional catch-all', () => {
    expect(winner('/api/v1/things/special')).toBe('/api/v1/things/special')
    expect(winner('/api/v1/things/abc')).toBe('/api/v1/things/[id]')
    expect(winner('/api/v1/things/a/b')).toBe('/api/v1/things/[...rest]')
    expect(winner('/api/v1/things')).toBe('/api/v1/things')
  })

  it('lets an optional catch-all match the bare prefix when nothing else does', () => {
    const only = [{ pattern: '/x/[[...slug]]', segments: compileRoutePattern('/x/[[...slug]]') }]
    expect(bestMatch(only, pathSegments('/x'))?.pattern).toBe('/x/[[...slug]]')
    expect(bestMatch(only, pathSegments('/x/a/b'))?.pattern).toBe('/x/[[...slug]]')
  })

  it('does not let a catch-all match zero segments', () => {
    const only = [{ pattern: '/x/[...slug]', segments: compileRoutePattern('/x/[...slug]') }]
    expect(bestMatch(only, pathSegments('/x'))).toBeNull()
  })

  it('is what the registry matches with', () => {
    expect(matchRoute('/api/v1/characters/abc')).toBe('/api/v1/characters/[id]')
    expect(matchRoute('/api/v1/no-such-resource-here')).toBeNull()
  })
})

describe('routeParams', () => {
  it('decodes a dynamic segment and each catch-all segment', () => {
    const segments = compileRoutePattern('/api/[id]/files/[...path]')
    expect(routeParams(segments, pathSegments('/api/a%20b/files/one/t%C3%A9/three'))).toEqual({
      id: 'a b',
      path: ['one', 'té', 'three'],
    })
  })

  it('leaves out an empty optional catch-all', () => {
    expect(routeParams(compileRoutePattern('/x/[[...slug]]'), pathSegments('/x'))).toEqual({})
  })

  it('refuses a segment that is not valid percent-encoding', () => {
    expect(() => routeParams(compileRoutePattern('/x/[id]'), pathSegments('/x/%E0%A4%A'))).toThrow(RouteParamDecodeError)
  })
})
