/**
 * @jest-environment node
 *
 * GET /api/v1/system/api-schema (API-contract spec §5.5): the registry as
 * JSON. The endpoint answers `buildApiSchema()`; every operation the registry
 * declares appears once, and every declared body and query schema converts to
 * JSON Schema.
 *
 * Guards: app/api/v1/system/api-schema/route.ts,
 *         buildApiSchema in lib/api/contract/index.ts
 */

import { NextRequest } from 'next/server'

import { GET } from '@/app/api/v1/system/api-schema/route'
import { API, RESOURCES, buildApiSchema, canonicalJson, type ApiSchema, type ApiSchemaOperation } from '@/lib/api/contract'
import { VERBS, type OperationSpec, type RouteSpec } from '@/lib/api/contract/define'
import packageJson from '@/package.json'
import { createHash } from 'crypto'

jest.mock('@/lib/logger', () => {
  const mockChild = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return {
    logger: {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn(() => mockChild),
    },
  }
})

const URL_BASE = 'http://localhost/api/v1/system/api-schema'

/** Every operation the registry declares, keyed `VERB path [action]`. */
function registryOperations(): Map<string, OperationSpec> {
  const out = new Map<string, OperationSpec>()
  for (const [path, route] of Object.entries(API) as Array<[string, RouteSpec]>) {
    for (const verb of VERBS) {
      const spec = route[verb]
      if (!spec) continue
      if (spec.default) out.set(`${verb} ${path}`, spec.default)
      for (const [action, op] of Object.entries(spec.actions ?? {})) out.set(`${verb} ${path} ?action=${action}`, op)
    }
  }
  return out
}

/** Every operation in a built schema, keyed as above. */
function schemaOperations(schema: ApiSchema): Map<string, ApiSchemaOperation> {
  const out = new Map<string, ApiSchemaOperation>()
  for (const resource of schema.resources) {
    for (const route of resource.routes) {
      for (const verb of VERBS) {
        const spec = route.verbs[verb]
        if (!spec) continue
        if (spec.default) out.set(`${verb} ${route.path}`, spec.default)
        for (const [action, op] of Object.entries(spec.actions)) out.set(`${verb} ${route.path} ?action=${action}`, op)
      }
    }
  }
  return out
}

describe('GET /api/v1/system/api-schema', () => {
  it('answers buildApiSchema() with the package version', async () => {
    const res = await GET(new NextRequest(URL_BASE))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(buildApiSchema(packageJson.version))))
  })

  it('refuses an action, as the registry declares none', async () => {
    const res = await GET(new NextRequest(`${URL_BASE}?action=zzz`))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Unknown action: zzz', availableActions: [] })
  })

  it('is declared in the registry under the system resource', () => {
    expect(API['/api/v1/system/api-schema'].GET.default.effect).toBe('read')
  })
})

describe('buildApiSchema', () => {
  const schema = buildApiSchema('9.9.9-test')

  it('carries the envelope §5.5 describes', () => {
    expect(schema.schemaVersion).toBe(1)
    expect(schema.quilltapVersion).toBe('9.9.9-test')
    expect(schema.conventions.actionParameter).toBe('action')
    expect(Object.keys(schema.conventions.effects).sort()).toEqual(['destructive', 'read', 'write'])
    expect(schema.conventions.error).toMatchObject({ type: 'object', required: ['error'] })
  })

  it('hashes the canonical JSON of the resources, independent of the version', () => {
    expect(schema.hash).toBe(createHash('sha256').update(canonicalJson(schema.resources)).digest('hex'))
    expect(buildApiSchema('0.0.1').hash).toBe(schema.hash)
  })

  it('is deterministic', () => {
    expect(JSON.stringify(buildApiSchema('9.9.9-test'))).toBe(JSON.stringify(schema))
  })

  it('lists every resource in name order and every route once', () => {
    const names = schema.resources.map((r) => r.name)
    expect(names).toEqual([...names].sort())
    expect(names.sort()).toEqual(RESOURCES.map((r) => r.name).sort())
    const paths = schema.resources.flatMap((r) => r.routes.map((route) => route.path))
    expect(new Set(paths).size).toBe(paths.length)
    expect([...paths].sort()).toEqual(Object.keys(API).sort())
  })

  it('describes every registry operation with its metadata', () => {
    const declared = registryOperations()
    const described = schemaOperations(schema)
    expect([...described.keys()].sort()).toEqual([...declared.keys()].sort())
    for (const [key, op] of declared) {
      const out = described.get(key)!
      expect({ key, summary: out.summary, effect: out.effect, agentOnly: out.agentOnly, returns: out.returns }).toEqual({
        key,
        summary: op.summary,
        effect: op.effect,
        agentOnly: op.agentOnly === true,
        returns: op.returns ?? 'json',
      })
      expect({ key, response: out.response }).toEqual({ key, response: op.response ?? null })
    }
  })

  it('converts every declared input and query to JSON Schema', () => {
    const declared = registryOperations()
    const described = schemaOperations(schema)
    let inputs = 0
    let queries = 0
    for (const [key, op] of declared) {
      const out = described.get(key)!
      if (op.input) {
        inputs++
        expect({ key, schema: out.input?.$schema }).toEqual({ key, schema: 'http://json-schema.org/draft-07/schema#' })
      } else {
        expect({ key, input: out.input }).toEqual({ key, input: null })
      }
      if (op.query) {
        queries++
        expect({ key, schema: out.query?.$schema }).toEqual({ key, schema: 'http://json-schema.org/draft-07/schema#' })
      } else {
        expect({ key, query: out.query }).toEqual({ key, query: null })
      }
    }
    expect(inputs).toBeGreaterThan(0)
    expect(queries).toBeGreaterThan(0)
  })
})
