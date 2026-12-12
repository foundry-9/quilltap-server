/**
 * @jest-environment node
 *
 * scripts/generate-api-reference.ts (API-contract spec §5.6): the generated
 * region of docs/developer/API.md and the prose check that keeps hand-written
 * API references honest.
 */

import fs from 'fs'
import path from 'path'

import {
  API_MD_PATH,
  REGION_END,
  REGION_START,
  checkProse,
  renderReference,
  splitRegion,
  typeOf,
} from '../../../scripts/generate-api-reference'
import { buildApiSchema } from '@/lib/api/contract'

const ROOT = path.resolve(__dirname, '..', '..', '..')

describe('the prose check', () => {
  it('passes real routes, verbs and actions, however a parameter is written', () => {
    const text = [
      'Call `GET /api/v1/tags` to list tags.',
      'Rename with PUT /api/v1/tags/[id] or `PUT /api/v1/tags/{id}`.',
      'Favourite one: `POST /api/v1/characters/abc-123?action=favorite`.',
      'Either `POST /api/v1/wardrobe?action=move-to-tier|copy-to-tier`.',
      'A placeholder is skipped: `POST /api/v1/characters/[id]?action=<name>`.',
      'Optional query: GET /api/v1/wardrobe[?includeArchived=true]',
      'The socket: GET /api/v1/system/realtime/stream',
    ].join('\n')
    expect(checkProse(text, 'x.md')).toEqual([])
  })

  it('catches a path that is not a registry route', () => {
    const problems = checkProse('Old docs said `GET /api/v1/system/plugins/initialize`.', 'x.md')
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ file: 'x.md', line: 1 })
    expect(problems[0].problem).toMatch(/not a route in the API registry/)
  })

  it('catches a verb the route does not export', () => {
    const problems = checkProse('\n`PATCH /api/v1/tags`', 'x.md')
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ line: 2, problem: '/api/v1/tags has no PATCH' })
  })

  it('catches an action the verb does not declare, including one of several', () => {
    expect(checkProse('`POST /api/v1/files?action=write`', 'x.md')[0].problem).toBe(
      'POST /api/v1/files does not declare ?action=write'
    )
    // Declared on GET, not on POST.
    expect(checkProse('`POST /api/v1/characters/[id]?action=export`', 'x.md')).toHaveLength(1)
    expect(checkProse('`POST /api/v1/wardrobe?action=move-to-tier|teleport`', 'x.md').map((p) => p.problem)).toEqual([
      'POST /api/v1/wardrobe does not declare ?action=teleport',
    ])
  })
})

describe('the region', () => {
  const schema = buildApiSchema('1.0.0')

  it('is deterministic and does not depend on the version', () => {
    expect(renderReference(buildApiSchema('2.0.0'))).toBe(renderReference(schema))
  })

  it('has one table per route and names every action', () => {
    const region = renderReference(schema)
    expect(region.startsWith(REGION_START)).toBe(true)
    expect(region.endsWith(REGION_END)).toBe(true)
    for (const resource of schema.resources) {
      for (const route of resource.routes) {
        expect(region).toContain(`#### \`${route.path}\``)
        for (const spec of Object.values(route.verbs)) {
          for (const action of Object.keys(spec!.actions)) expect(region).toContain(`| \`${action}\` |`)
        }
      }
    }
  })

  it('is current in API.md', () => {
    const parts = splitRegion(fs.readFileSync(path.join(ROOT, API_MD_PATH), 'utf8'))
    expect(parts).not.toBeNull()
    expect(parts!.region).toBe(renderReference(schema))
  })

  it('splits only a document with one well-ordered region', () => {
    expect(splitRegion('no markers')).toBeNull()
    expect(splitRegion(`${REGION_END}\n${REGION_START}`)).toBeNull()
    expect(splitRegion(`a${REGION_START}b${REGION_END}c`)).toEqual({ before: 'a', region: `${REGION_START}b${REGION_END}`, after: 'c' })
  })

  it('writes JSON Schema types compactly', () => {
    expect(typeOf({ type: 'string', format: 'uuid' })).toBe('string (uuid)')
    expect(typeOf({ type: 'string', enum: ['a', 'b'] })).toBe("'a' | 'b'")
    expect(typeOf({ type: 'array', items: { type: 'number' } })).toBe('number[]')
    expect(typeOf({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toBe('string | null')
    expect(typeOf({})).toBe('any')
    expect(typeOf({ not: {} })).toBe('refused (400)')
  })
})
