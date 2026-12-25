/**
 * @jest-environment jsdom
 */

/** The image options request, and finding one option that applies to a model. */

import type { ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { fetchImageOptionsSchema, findOptionField } from '@/lib/ui/image-generation/options-schema'

const realFetch = global.fetch
afterEach(() => {
  global.fetch = realFetch
})

describe('fetchImageOptionsSchema', () => {
  const fetcher = jest.fn()
  beforeEach(() => {
    fetcher.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ optionsSchema: null }) })
    global.fetch = fetcher as unknown as typeof fetch
  })
  const asked = () => new URL(fetcher.mock.calls[0][0] as string)

  it('asks for a provider and model, carrying the signal', async () => {
    const { signal } = new AbortController()
    await expect(fetchImageOptionsSchema('ACME', 'brush/2 xl', signal)).resolves.toEqual({ optionsSchema: null })
    expect(asked().pathname).toBe('/api/v1/image-profiles')
    expect(Object.fromEntries(asked().searchParams)).toEqual({
      action: 'options-schema',
      provider: 'ACME',
      model: 'brush/2 xl',
    })
    expect(fetcher.mock.calls[0][1]).toEqual({ signal })
  })

  it('names no model when none is chosen', async () => {
    await fetchImageOptionsSchema('ACME', '', new AbortController().signal)
    expect(asked().searchParams.has('model')).toBe(false)
  })
})

describe('findOptionField', () => {
  const schema = {
    groups: [
      { fields: [{ key: 'seed' }] },
      { fields: [{ key: 'steps', appliesToModels: ['flux'], label: 'flux steps' }, { key: 'steps', appliesToModels: ['sd'], label: 'sd steps' }] },
    ],
  } as unknown as ProviderOptionsSchema

  it('looks in every group', () => {
    expect(findOptionField(schema, 'seed')?.key).toBe('seed')
  })

  it('takes the field that applies to the model', () => {
    expect(findOptionField(schema, 'steps', 'sd-3')?.label).toBe('sd steps')
    expect(findOptionField(schema, 'steps', 'flux-pro')?.label).toBe('flux steps')
  })

  it('finds nothing for another model, key or an absent schema', () => {
    expect(findOptionField(schema, 'steps', 'dalle')).toBeUndefined()
    expect(findOptionField(schema, 'guidance')).toBeUndefined()
    expect(findOptionField(null, 'seed')).toBeUndefined()
  })
})
