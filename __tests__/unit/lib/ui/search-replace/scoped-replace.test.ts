/**
 * The scoped Search & Replace wizard: how it opens, and when each step may go
 * forward or back.
 */

import { WIZARD_STEPS, canGoBackFrom, canProceedFrom, initialStateFor, type SearchReplaceState } from '@/lib/ui/search-replace/scoped-replace'

const scope = { type: 'chat', chatId: 'c-1' } as any
const state = (over: Partial<SearchReplaceState>): SearchReplaceState => ({ ...initialStateFor(undefined), ...over })
const found = (messageMatches: number, memoryMatches: number) => ({ messageMatches, memoryMatches }) as any

describe('initialStateFor', () => {
  it('opens on the scope step with nothing typed and both kinds included', () => {
    expect(initialStateFor(undefined)).toEqual({
      currentStep: 'scope',
      scope: null,
      searchText: '',
      replaceText: '',
      includeMessages: true,
      includeMemories: true,
      confirmed: false,
      preview: null,
      loadingPreview: false,
      previewError: null,
      executing: false,
      executionPhase: '',
      result: null,
      error: null,
    })
  })

  it('skips the scope step when a scope is given', () => {
    expect(initialStateFor(scope)).toMatchObject({ currentStep: 'search', scope })
  })
})

describe('canProceedFrom', () => {
  it('needs a scope on the first step', () => {
    expect(canProceedFrom(state({}))).toBe(false)
    expect(canProceedFrom(state({ scope }))).toBe(true)
  })

  it.each([
    ['words and message matches', 'oak', found(1, 0), true],
    ['words and memory matches', 'oak', found(0, 2), true],
    ['no matches', 'oak', found(0, 0), false],
    ['no preview yet', 'oak', null, false],
    ['only spaces typed', '  ', found(3, 3), false],
  ])('on the search step: %s', (_label, searchText, preview, allowed) => {
    expect(canProceedFrom(state({ currentStep: 'search', searchText, preview }))).toBe(allowed)
  })

  it('needs the box ticked to confirm', () => {
    expect(canProceedFrom(state({ currentStep: 'confirm' }))).toBe(false)
    expect(canProceedFrom(state({ currentStep: 'confirm', confirmed: true }))).toBe(true)
  })

  it('waits while processing, and may always leave the results', () => {
    expect(canProceedFrom(state({ currentStep: 'processing', confirmed: true }))).toBe(false)
    expect(canProceedFrom(state({ currentStep: 'results' }))).toBe(true)
    expect(canProceedFrom(state({ currentStep: 'elsewhere' as never }))).toBe(false)
  })
})

describe('canGoBackFrom', () => {
  it('goes back from the search and confirm steps only', () => {
    expect(WIZARD_STEPS.map((s) => [s.id, canGoBackFrom(s.id)])).toEqual([
      ['scope', false],
      ['search', true],
      ['confirm', true],
      ['processing', false],
      ['results', false],
    ])
  })
})
