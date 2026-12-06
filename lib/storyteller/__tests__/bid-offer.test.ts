/**
 * The bid menu and tools that delete only on some inputs (`state` with
 * `delete`, curl with DELETE). Naming one must not make every bid a Destroy
 * bid: it counts as a write, and the speaking turn's ceiling refuses the
 * deleting call unless the bid claimed Destroy.
 */

import { buildBidOffer } from '../bid-call'
import { computeBidTier } from '../tiers'
import type { ParsedBid } from '../types'
import { toolEffectSpecFromDeclaration, type ToolEffectSpec } from '@/lib/tools/effect-types'

const tool = (name: string) => ({ function: { name } })
const bid = (statedTier: ParsedBid['statedTier'], tools: string[]): ParsedBid => ({ speak: true, statedTier, tools, plan: 'x' })

/** A plugin tool declared the way curl declares itself. */
const curlLike = toolEffectSpecFromDeclaration({
  max: 'destroy',
  of: (input: Record<string, unknown>) => (input.request === 'DELETE' ? 'destroy' : input.request ? 'write' : 'read'),
  notes: { read: 'Only GET.', write: 'No DELETE.' },
}) as ToolEffectSpec

/** A plugin tool whose every writing use deletes: no note for a write ceiling. */
const wipeOnly = toolEffectSpecFromDeclaration({
  max: 'destroy',
  of: (input: Record<string, unknown>) => (input.dryRun ? 'read' : 'destroy'),
  notes: { read: 'Dry runs only.' },
}) as ToolEffectSpec

describe('buildBidOffer: tools that delete only on some inputs', () => {
  const offer = buildBidOffer({
    tools: [tool('search'), tool('doc_write_file'), tool('doc_open_document'), tool('state'), tool('curl'), tool('run_custom')],
    customToolEffects: new Map(),
    pluginToolEffects: new Map([['curl', curlLike]]),
    silent: false,
  })

  it('counts them as writes on the menu and lists them apart', () => {
    expect(offer.tools).toEqual({ search: 'read', doc_write_file: 'write', doc_open_document: 'write', state: 'write', curl: 'write' })
    expect(offer.destroyByInput).toEqual(['curl', 'state'])
  })

  it('offers the Destroy tier, since a deleting call is possible', () => {
    expect(offer.destroyOffered).toBe(true)
  })

  it('leaves a bid that names one at the tier it would have had before', () => {
    expect(computeBidTier(bid('act', ['state']), offer)).toMatchObject({ tier: 'act', raised: false })
    expect(computeBidTier(bid('lookup', ['curl']), offer)).toMatchObject({ tier: 'act', raised: true })
  })

  it('lets a Destroy claim stand', () => {
    expect(computeBidTier(bid('destroy', ['state']), offer)).toMatchObject({ tier: 'destroy' })
  })
})

describe('buildBidOffer: tools that always delete', () => {
  it('counts a static destroy tool, and a computed one with no use under a write ceiling, at destroy', () => {
    const offer = buildBidOffer({
      tools: [tool('doc_delete_file'), tool('mcp_wipe'), tool('mcp_purge')],
      customToolEffects: new Map(),
      pluginToolEffects: new Map<string, ToolEffectSpec>([['mcp_wipe', 'destroy'], ['mcp_purge', wipeOnly]]),
      silent: false,
    })
    expect(offer.tools).toEqual({ doc_delete_file: 'destroy', mcp_wipe: 'destroy', mcp_purge: 'destroy' })
    expect(offer.destroyByInput).toEqual([])
    expect(computeBidTier(bid('act', ['mcp_purge']), offer)).toMatchObject({ tier: 'destroy', raised: true })
  })

  it('offers no Destroy tier when nothing on the menu can delete', () => {
    const offer = buildBidOffer({
      tools: [tool('search'), tool('doc_write_file')],
      customToolEffects: new Map(),
      pluginToolEffects: new Map(),
      silent: false,
    })
    expect(offer.destroyOffered).toBe(false)
    expect(computeBidTier(bid('destroy', []), offer)).toMatchObject({ tier: 'act' })
  })
})
