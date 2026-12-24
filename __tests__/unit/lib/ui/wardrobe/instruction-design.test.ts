/**
 * Import from Instructions: reading a design off the stream, the words for what
 * Aurora is doing and cannot reach, and the proposal sent back for revision.
 */

import {
  currentProposal,
  DEFAULTS_URL,
  DESIGN_MESSAGES,
  DESIGN_URL,
  describeAuroraActivity,
  describeWebReach,
  readDesign,
  toDesignReview,
  type DesignDone,
} from '@/lib/ui/wardrobe/instruction-design'
import type { AgentResultFrame } from '@/lib/chat/stream-frame-schema'

const frame = (proposal: unknown, over: Record<string, unknown> = {}) =>
  ({ result: { proposal }, provider: 'anthropic', modelName: 'm', ...over }) as unknown as AgentResultFrame

const piece = (title: string, types: string[]) => ({
  title,
  description: `${title} described`,
  imagePrompt: `${title} drawn`,
  types,
  appropriateness: 'day',
})

describe('readDesign', () => {
  it('reads a whole design and who made it', () => {
    const proposal = { items: [piece('Coat', ['top'])], outfit: { title: 'Look' }, reuse: [{ id: 'r' }], notes: 'n' }
    expect(readDesign(frame(proposal))).toEqual({ proposal, designedBy: 'anthropic • m' })
  })

  it('fills in what the design leaves out or garbles', () => {
    expect(readDesign(frame({ items: [], reuse: 'x', notes: 3 }, { modelName: '' }))).toEqual({
      proposal: { items: [], outfit: null, reuse: [], notes: '' },
      designedBy: 'anthropic',
    })
  })

  it.each([undefined, 'text', {}, { items: 'none' }])('reads nothing from %j', (proposal) => {
    expect(readDesign(frame(proposal))).toBeNull()
  })
})

describe('addresses and failure words', () => {
  it('asks the General wardrobe to design and for its defaults', () => {
    expect(DESIGN_URL).toBe('/api/v1/wardrobe?action=design-from-instructions')
    expect(DEFAULTS_URL).toBe('/api/v1/wardrobe?action=design-defaults')
  })

  it('names the status when Aurora cannot begin', () => {
    expect(DESIGN_MESSAGES.cannotBegin(503)).toBe('Aurora could not begin (HTTP 503).')
  })
})

describe('describeAuroraActivity', () => {
  const line = (name: string, args?: Record<string, unknown>) =>
    describeAuroraActivity({ name, arguments: args } as never)

  it.each([
    ['search_web', { query: '"1968 uniform"' }, 'Enquiring abroad about “1968 uniform”'],
    ['search', { query: ' funeral ' }, 'Leafing through the stores for “funeral”'],
    ['curl', { url: 'https://example.org/a?q=secret' }, 'Reading example.org'],
    ['curl', { url: 'not a url' }, 'Reading not a url'],
    ['curl', { url: 'mailto:someone' }, 'Reading mailto:someone'],
    ['curl', {}, 'Reading a page'],
    ['doc_read_file', { path: 'Notes/ch9.md' }, 'Opening Notes/ch9.md'],
    ['doc_read_file', { uri: 'qtap://a' }, 'Opening qtap://a'],
    ['doc_read_file', {}, 'Opening a document'],
    ['doc_grep', { query: 'hat' }, 'Combing the papers for “hat”'],
    ['doc_list_files', { folder: 'Hats' }, 'Surveying the shelves of Hats'],
    ['doc_list_files', {}, 'Surveying the shelves'],
    ['doc_read_frontmatter', { path: 'a.md' }, 'Consulting a.md'],
    ['doc_read_heading', { uri: 'qtap://b' }, 'Consulting qtap://b'],
    ['doc_read_heading', {}, 'Consulting a document'],
    ['lookup_character', { character: 'Mara' }, 'Taking Mara’s measure'],
    ['lookup_character', { character: 7 }, 'Taking someone’s measure'],
    ['lookup_memories', {}, 'Turning over the memories'],
    ['lookup_messages', {}, 'Recalling a conversation'],
    ['read_messages', {}, 'Recalling a conversation'],
    ['run_sql', {}, 'Consulting the ledgers'],
    ['submit_final_response', {}, 'Pinning the design'],
    ['mystery', {}, 'Working with mystery'],
  ])('words %s %j', (name, args, words) => {
    expect(line(name, args)).toBe(words)
  })

  it('copes with a call that has no arguments yet', () => {
    expect(line('curl')).toBe('Reading a page')
  })
})

describe('describeWebReach', () => {
  const reach = (searchConfigured: boolean, profileAllowsSearch: boolean, curlConfigured: boolean, native = false) =>
    describeWebReach({ searchConfigured, profileAllowsSearch, curlConfigured, profileSearchesNatively: native })

  it('says nothing when all of it is to hand, native search included', () => {
    expect(reach(true, true, true)).toBeNull()
    expect(reach(false, false, true, true)).toBeNull()
  })

  it('says why neither searching nor fetching is possible', () => {
    expect(reach(true, false, false)).toMatch(/profile does not permit web search and no page-fetching/)
    expect(reach(false, true, false)).toMatch(/^No search provider is configured and no page-fetching/)
  })

  it('says when pages cannot be opened', () => {
    expect(reach(true, true, false)).toMatch(/may search the web but not open the pages/)
  })

  it('says why she can open pages but not search', () => {
    expect(reach(true, false, true)).toMatch(/not search for them: this model’s profile does not permit/)
    expect(reach(false, true, true)).toMatch(/not search for them: no search provider is configured/)
  })
})

describe('the review pane', () => {
  const done: DesignDone = {
    proposal: {
      items: [piece('Coat', ['top']), piece('Skirt', ['bottom'])] as never,
      outfit: { title: 'Board Meeting', description: 'sharp', appropriateness: 'work' },
      reuse: [{ id: 'old-1', title: 'Pearls', types: ['accessories'] }],
      notes: 'Built round the pearls.',
    },
    designedBy: 'anthropic • m',
  }

  it('opens with everything selected', () => {
    const review = toDesignReview(done)
    expect(review.items.map((i) => i.selected)).toEqual([true, true])
    expect(review.reused).toEqual([{ id: 'old-1', title: 'Pearls', types: ['accessories'], selected: true }])
    expect(review.outfit).toMatchObject({ enabled: true, title: 'Board Meeting' })
    expect(review).toMatchObject({ notes: 'Built round the pearls.', designedBy: 'anthropic • m' })
  })

  it('counts a reused piece toward an outfit of one new piece', () => {
    const one = toDesignReview({ ...done, proposal: { ...done.proposal, items: [done.proposal.items[0]] } })
    expect(one.outfit.enabled).toBe(true)
  })

  it('sends back the design as edited: ticked pieces, the outfit and the reused ids', () => {
    const review = toDesignReview(done)
    review.items[1].selected = false
    review.items[0].title = 'Navy Coat'
    review.outfit = { ...review.outfit, title: 'The Board' }

    expect(currentProposal(review)).toEqual({
      items: [{ ...piece('Coat', ['top']), title: 'Navy Coat' }],
      outfit: { title: 'The Board', description: 'sharp', appropriateness: 'work' },
      reuseItemIds: ['old-1'],
    })
  })

  it('sends no outfit when too little is left for one, and no unticked reuse', () => {
    const review = toDesignReview(done)
    review.items[1].selected = false
    review.reused[0].selected = false
    expect(currentProposal(review)).toMatchObject({ outfit: null, reuseItemIds: [] })
  })

  it('sends no outfit that was unticked', () => {
    const review = toDesignReview(done)
    review.outfit.enabled = false
    expect(currentProposal(review).outfit).toBeNull()
  })
})
