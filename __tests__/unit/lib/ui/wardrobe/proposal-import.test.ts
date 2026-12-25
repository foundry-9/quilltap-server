/**
 * A reviewed proposal becoming wardrobe items: the pieces first, then the
 * outfit that bundles them, with what failed reported back.
 */

import { importProposal, type ProposalImportPiece, type ProposalImportRequest } from '@/lib/ui/wardrobe/proposal-import'

const originalFetch = global.fetch
const fetchMock = jest.fn()
let warn: jest.SpyInstance
let refuse: (body: any) => boolean
let made = 0

beforeEach(() => {
  made = 0
  refuse = () => false
  fetchMock.mockReset().mockImplementation(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    const no = refuse(body)
    const out = no ? { error: 'No room' } : { wardrobeItem: { id: `id-${++made}`, title: body.title, types: body.types } }
    return { ok: !no, status: no ? 500 : 201, text: async () => JSON.stringify(out) }
  })
  global.fetch = fetchMock as unknown as typeof fetch
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())
afterAll(() => {
  global.fetch = originalFetch
})

const piece = (title: string, over: Partial<ProposalImportPiece> = {}): ProposalImportPiece => ({
  title,
  description: '',
  imagePrompt: '  ',
  types: ['top'],
  appropriateness: '',
  ...over,
})
const outfit = { title: ' Evening ', description: ' ', appropriateness: ' dinner ', replace: true }
const options = { container: { scope: 'character' as const, id: 'c1' }, logLabel: 'test' }
const run = (request: ProposalImportRequest, over: object = {}) => importProposal({ ...options, ...over }, request)
const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body))

describe('importProposal', () => {
  it('creates the pieces in order, then the outfit bundling them', async () => {
    const result = await run({ pieces: [piece('Shirt'), piece('Trousers', { types: ['bottom'] })], outfit })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/characters/c1/wardrobe')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    expect(bodies()[0]).toEqual({
      title: 'Shirt',
      description: null,
      imagePrompt: null,
      types: ['top'],
      appropriateness: null,
      isDefault: false,
    })
    expect(bodies()[2]).toEqual({
      title: 'Evening',
      description: null,
      types: ['top', 'bottom'],
      appropriateness: 'dinner',
      componentItemIds: ['id-1', 'id-2'],
      replace: true,
      isDefault: false,
    })
    expect(result).toMatchObject({ failedTitles: [], outfitOutcome: 'created', outfitPieceCount: 2, outfit: { id: 'id-3' } })
    expect(result.created).toHaveLength(2)
  })

  it('files everything under a folder, in the container’s own collection', async () => {
    await run(
      {
        pieces: [piece('A', { description: 'd', imagePrompt: ' p ', appropriateness: 'a' }), piece('B')],
        outfit: { ...outfit, description: ' long ', replace: false },
      },
      { folder: 'Gala', container: { scope: 'general', id: null } },
    )
    expect(fetchMock.mock.calls.every((c) => c[0] === '/api/v1/wardrobe')).toBe(true)
    expect(bodies()[0]).toMatchObject({ description: 'd', imagePrompt: 'p', appropriateness: 'a', folder: 'Gala' })
    expect(bodies()[2]).toMatchObject({ description: 'long', replace: false, folder: 'Gala' })
  })

  it('makes no outfit when none is asked for', async () => {
    const result = await run({ pieces: [piece('A')], outfit: null })
    expect(result).toMatchObject({ outfit: null, outfitOutcome: 'none', outfitPieceCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('leaves a failed piece out, names it and warns', async () => {
    refuse = (b) => b.title === 'Bad'
    const result = await run({ pieces: [piece('One'), piece('Bad'), piece('Two')], outfit })
    expect(result.failedTitles).toEqual(['Bad'])
    expect(bodies()[3].componentItemIds).toEqual(['id-1', 'id-2'])
    expect(warn).toHaveBeenCalledWith('[test] Failed to create item:', 'Bad', 'No room')
  })

  it('counts an answer without an item as a failure', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '{}' })
    const result = await run({ pieces: [piece('A')], outfit: null })
    expect(result).toMatchObject({ created: [], failedTitles: ['A'] })
  })

  it('bundles reused items with new ones', async () => {
    const result = await run({ pieces: [piece('A')], outfit, reusedItems: [{ id: 'old', types: ['footwear'] }] })
    expect(bodies()[1]).toMatchObject({ componentItemIds: ['id-1', 'old'], types: ['top', 'footwear'] })
    expect(result).toMatchObject({ outfitOutcome: 'created', outfitPieceCount: 2 })
  })

  it('will not bundle a single piece', async () => {
    const result = await run({ pieces: [piece('A')], outfit })
    expect(result).toMatchObject({ outfit: null, outfitOutcome: 'too-few', outfitPieceCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('will not bundle old pieces alone', async () => {
    refuse = () => true
    const reusedItems = [
      { id: 'o1', types: ['top' as const] },
      { id: 'o2', types: ['bottom' as const] },
    ]
    const result = await run({ pieces: [piece('A')], outfit, reusedItems })
    expect(result.outfitOutcome).toBe('too-few')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a failed outfit, keeping the pieces', async () => {
    refuse = (b) => !!b.componentItemIds
    const result = await run({ pieces: [piece('A'), piece('B')], outfit })
    expect(result).toMatchObject({ outfit: null, outfitOutcome: 'failed' })
    expect(result.created).toHaveLength(2)
    expect(warn).toHaveBeenCalledWith('[test] Failed to create outfit:', 'Evening', 'No room')
  })

  it('calls afterCreate for each piece and then the outfit', async () => {
    const afterCreate = jest.fn().mockResolvedValue(undefined)
    await run({ pieces: [piece('A'), piece('B')], outfit, afterCreate })
    expect(afterCreate.mock.calls.map((c) => [c[0].id, c[1]])).toEqual([
      ['id-1', 'A'],
      ['id-2', 'B'],
      ['id-3', 'Evening'],
    ])
  })
})
