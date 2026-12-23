/**
 * `applyAcceptedRefinements` — each accepted refinement goes through the route
 * its field belongs to, and a second try does not make again what the first
 * made (5.0 port, L12).
 */

import { applyAcceptedRefinements, type AcceptedRefinement } from '@/lib/ui/character/optimizer-apply'
import type { OptimizerSuggestion } from '@/lib/ui/character/optimizer'

const accept = (id: string, fields: Partial<OptimizerSuggestion>, amended?: string): AcceptedRefinement => {
  const suggestion = { id, currentValue: '', proposedValue: `new ${id}`, rationale: '', significance: 1, memoryExcerpts: [], field: 'identity', ...fields }
  return { suggestion, finalValue: amended ?? suggestion.proposedValue, edited: amended !== undefined }
}

const originalFetch = global.fetch
let asked: Array<{ at: string; body: unknown }>
/** The names whose creation the server refuses. */
let refused: string[]

beforeEach(() => {
  asked = []
  refused = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    if (init?.method) asked.push({ at: `${init.method} ${url}`, body })
    const ok = !refused.includes(body?.name ?? body?.title)
    return { ok, status: ok ? 200 : 500, json: async () => (init?.method ? {} : { character: { id: 'c1', aliases: ['Keeper'] } }) }
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = originalFetch
})

const GARMENT = { title: 'Oilskin', description: 'Yellow.', types: ['top'] }

it('sends each to its own route: the row, then the prompts, the scenarios and the wardrobe', async () => {
  const errors = await applyAcceptedRefinements('c1', [
    accept('a', { field: 'identity' }),
    accept('b', { field: 'talkativeness', proposedValue: '4' }),
    accept('c', { field: 'aliases', proposedValue: ' Mags ' }),
    accept('d', { field: 'scenarios', subId: 's1' }),
    accept('e', { field: 'systemPrompt', subId: 'p1' }),
    accept('f', { field: 'systemPrompt', name: 'Storm voice' }),
    accept('g', { field: 'wardrobeItems', wardrobeItem: GARMENT }, 'My own words'),
  ])
  expect(errors).toEqual([])
  expect(asked).toEqual([
    { at: 'PUT /api/v1/characters/c1', body: { identity: 'new a', talkativeness: 1, aliases: ['Keeper', 'Mags'] } },
    { at: 'PUT /api/v1/characters/c1/prompts/p1', body: { content: 'new e' } },
    { at: 'POST /api/v1/characters/c1/prompts', body: { name: 'Storm voice', content: 'new f' } },
    { at: 'PUT /api/v1/characters/c1/scenarios?scenarioId=s1', body: { content: 'new d' } },
    { at: 'POST /api/v1/characters/c1/wardrobe', body: expect.objectContaining({ title: 'Oilskin', description: 'My own words' }) },
  ])
})

it('does not make again what an earlier try made, when it is given the ids', async () => {
  const accepted = [
    accept('f', { field: 'systemPrompt', name: 'Plain speech' }),
    accept('g', { field: 'systemPrompt', name: 'Storm voice' }),
    accept('h', { field: 'wardrobeItems', wardrobeItem: GARMENT }),
  ]
  const created = new Set<string>()
  refused = ['Storm voice']
  expect(await applyAcceptedRefinements('c1', accepted, created)).toEqual(['The new system prompt "Storm voice" could not be saved.'])
  expect([...created]).toEqual(['f', 'h'])

  refused = []
  asked = []
  expect(await applyAcceptedRefinements('c1', accepted, created)).toEqual([])
  expect(asked).toEqual([{ at: 'POST /api/v1/characters/c1/prompts', body: { name: 'Storm voice', content: 'new g' } }])
})

it('will not begin when the character cannot be read', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch
  await expect(applyAcceptedRefinements('c1', [accept('a', {})])).rejects.toThrow('Could not retrieve the character dossier')
})
