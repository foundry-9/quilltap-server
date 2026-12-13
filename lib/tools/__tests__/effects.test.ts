/**
 * Tool effects — the resolver and the tool-list ceiling filter.
 */

import {
  effectOfToolCall,
  maxEffectOfTool,
  describeCeilingRefusal,
  resolveToolPermit,
  offeredTools,
  toolEffectSpecFor,
  OPERATOR_TOOL_OFFER,
} from '../effects'
import {
  lowerToolEffect,
  isWithinCeiling,
  isComputedToolEffect,
  toolEffectSpecFromDeclaration,
} from '../effect-types'
import { customToolEffect } from '@/lib/pascal/tool-effect'

describe('effect resolution', () => {
  it('reads static, computed and plugin effects', () => {
    expect(effectOfToolCall('doc_read_file', {})).toBe('read')
    expect(effectOfToolCall('state', { operation: 'fetch' })).toBe('read')
    expect(effectOfToolCall('mcp_x', {}, { pluginToolEffects: new Map([['mcp_x', 'read']]) })).toBe('read')
    expect(effectOfToolCall('mcp_unknown', {})).toBe('write')
  })

  it('takes the maximum of a computed tool', () => {
    expect(maxEffectOfTool('state')).toBe('destroy')
    expect(maxEffectOfTool('doc_open_document')).toBe('write')
    expect(maxEffectOfTool('doc_delete_file')).toBe('destroy')
  })

  it('counts a state delete as a destroy, a set as a write, a fetch as a read', () => {
    expect(effectOfToolCall('state', { operation: 'fetch' })).toBe('read')
    expect(effectOfToolCall('state', { operation: 'set', path: 'a', value: 1 })).toBe('write')
    expect(effectOfToolCall('state', { operation: 'delete', path: 'a' })).toBe('destroy')
  })

  it('refuses a state delete under a write ceiling (an autonomous room without destructive permission) and keeps set', () => {
    const ctx = { offer: offeredTools(['state']), effectCeiling: 'write' as const }
    expect(resolveToolPermit('state', { operation: 'set', path: 'a', value: 1 }, ctx)).toMatchObject({ permitted: true, effect: 'write' })
    expect(resolveToolPermit('state', { operation: 'delete', path: 'a' }, ctx)).toMatchObject({
      permitted: false,
      refusal: 'above-ceiling',
      effect: 'destroy',
    })
    expect(resolveToolPermit('state', { operation: 'delete', path: 'a' }, { ...ctx, effectCeiling: 'destroy' as const })).toMatchObject({ permitted: true })
    // The tool stays listed under that ceiling, with a line saying what is allowed.
    const spec = toolEffectSpecFor('state')
    if (!spec || !isComputedToolEffect(spec)) throw new Error('state should declare a computed effect')
    expect(spec.usesAllowedUnder('write')).toContain('"delete"` will be refused')
    expect(spec.usesAllowedUnder('read')).toContain('only `operation: "fetch"`')
    expect(spec.usesAllowedUnder('destroy')).toBeNull()
  })

  it('lowers ceilings', () => {
    expect(lowerToolEffect(undefined, 'write')).toBe('write')
    expect(lowerToolEffect('read', 'write')).toBe('read')
    expect(isWithinCeiling('destroy', 'write')).toBe(false)
    expect(describeCeilingRefusal('x', 'write', 'none')).toMatch(/no effect/)
  })
})

describe('plugin tool effects', () => {
  const callEffect = toolEffectSpecFromDeclaration({
    max: 'write',
    of: (input: Record<string, unknown>) => (input.request === 'POST' ? 'write' : 'read'),
    notes: { read: 'Only GET requests are allowed this turn.' },
  })!
  const ctx = { pluginToolEffects: new Map([['fetcher', callEffect]]) }

  it('keeps a plain effect and refuses anything unreadable', () => {
    expect(toolEffectSpecFromDeclaration('read')).toBe('read')
    expect(toolEffectSpecFromDeclaration('sometimes')).toBeUndefined()
    expect(toolEffectSpecFromDeclaration({ max: 'write' })).toBeUndefined()
    expect(toolEffectSpecFromDeclaration({ max: 'huge', of: () => 'read' })).toBeUndefined()
    expect(toolEffectSpecFromDeclaration(null)).toBeUndefined()
  })

  it('judges each call by its input and the tool by its maximum', () => {
    expect(effectOfToolCall('fetcher', { url: 'https://example.com' }, ctx)).toBe('read')
    expect(effectOfToolCall('fetcher', { request: 'POST' }, ctx)).toBe('write')
    expect(maxEffectOfTool('fetcher', ctx)).toBe('write')
    expect(isComputedToolEffect(toolEffectSpecFor('fetcher', ctx))).toBe(true)
  })

  it('counts a misbehaving declaration as write for that call', () => {
    const throws = toolEffectSpecFromDeclaration({ max: 'write', of: () => { throw new Error('no') } })!
    const lies = toolEffectSpecFromDeclaration({ max: 'write', of: () => 'harmless' as never })!
    const map = { pluginToolEffects: new Map([['a', throws], ['b', lies]]) }
    expect(effectOfToolCall('a', {}, map)).toBe('write')
    expect(effectOfToolCall('b', {}, map)).toBe('write')
    expect(effectOfToolCall('fetcher', 'not an object', ctx)).toBe('write')
    expect(effectOfToolCall('fetcher', undefined, ctx)).toBe('write')
  })

  it('lets an answer above the declared maximum stand', () => {
    const spec = toolEffectSpecFromDeclaration({ max: 'read', of: () => 'destroy' })!
    expect(effectOfToolCall('x', {}, { pluginToolEffects: new Map([['x', spec]]) })).toBe('destroy')
  })

  it('offers its note only under a ceiling below the maximum', () => {
    if (!isComputedToolEffect(callEffect)) throw new Error('expected a computed effect')
    expect(callEffect.usesAllowedUnder('read')).toBe('Only GET requests are allowed this turn.')
    expect(callEffect.usesAllowedUnder('none')).toBeNull()
    expect(callEffect.usesAllowedUnder('write')).toBeNull()
  })

  it('never lets a plugin restate a built-in tool', () => {
    const spec = toolEffectSpecFromDeclaration('none')!
    expect(effectOfToolCall('doc_delete_file', {}, { pluginToolEffects: new Map([['doc_delete_file', spec]]) })).toBe('destroy')
  })

  it('refuses a write call under a read ceiling and permits a read one', () => {
    const permitCtx = { offer: offeredTools(['fetcher']), effectCeiling: 'read' as const, ...ctx }
    expect(resolveToolPermit('fetcher', { url: 'https://example.com' }, permitCtx)).toMatchObject({ permitted: true })
    expect(resolveToolPermit('fetcher', { request: 'POST' }, permitCtx)).toMatchObject({ permitted: false })
  })
})

describe('customToolEffect (D5)', () => {
  it('is read without effects and write with any', () => {
    expect(customToolEffect({ effects: undefined })).toBe('read')
    expect(customToolEffect({ effects: [] })).toBe('read')
    expect(customToolEffect({ effects: [{ target: 'state.a', value: 1 }] as never })).toBe('write')
    expect(customToolEffect({ effects: [{ log: 'it happened' }] as never })).toBe('write')
  })

  it('counts a filing as a write, so a read-ceiling turn refuses the tool', () => {
    const filing = { file: { store: 'project', folder: 'Archive Answers', title: 'T', content: '{{llm}}' } }
    expect(customToolEffect({ effects: [filing] as never })).toBe('write')
    expect(
      resolveToolPermit('run_custom', { tool: 'archive_query' }, {
        offer: offeredTools(['run_custom']),
        effectCeiling: 'read',
        customToolEffects: new Map([['archive_query', customToolEffect({ effects: [filing] as never })]]),
      })
    ).toMatchObject({ permitted: false })
  })

  it('is not changed by research: researching is reading', () => {
    // The derived effect reads `effects` alone; a researched tool with none stays `read`.
    const researched = { llm: { prompt: 'Speak.', errorMessage: 'Static.', research: 'instance' }, effects: undefined }
    expect(customToolEffect(researched)).toBe('read')
    expect(
      resolveToolPermit('run_custom', { tool: 'archive_query' }, {
        offer: offeredTools(['run_custom']),
        effectCeiling: 'read',
        customToolEffects: new Map([['archive_query', customToolEffect(researched)]]),
      })
    ).toEqual({ permitted: true, effect: 'read' })
  })
})

describe('resolveToolPermit', () => {
  it('refuses a built-in tool that was not offered', () => {
    const permit = resolveToolPermit('inventory_give', {}, { offer: offeredTools(['inventory_list']) })
    expect(permit).toMatchObject({ permitted: false, refusal: 'not-offered' })
  })

  it('admits an offered tool within the ceiling', () => {
    const permit = resolveToolPermit('doc_read_file', { path: 'a.md' }, {
      offer: offeredTools(['doc_read_file']),
      effectCeiling: 'read',
    })
    expect(permit).toEqual({ permitted: true, effect: 'read' })
  })

  it('refuses an offered tool above the ceiling with the ceiling message', () => {
    const permit = resolveToolPermit('doc_write_file', { path: 'a.md', content: 'x' }, {
      offer: offeredTools(['doc_write_file']),
      effectCeiling: 'read',
    })
    expect(permit).toMatchObject({ permitted: false, refusal: 'above-ceiling', effect: 'write' })
    if (!permit.permitted) expect(permit.message).toMatch(/allows only lookups/)
  })

  it('lets an operator run skip membership but not the ceiling', () => {
    expect(resolveToolPermit('rng', { type: 'd6' }, { offer: OPERATOR_TOOL_OFFER }).permitted).toBe(true)
    const capped = resolveToolPermit('doc_delete_file', { path: 'a.md' }, { offer: OPERATOR_TOOL_OFFER, effectCeiling: 'write' })
    expect(capped).toMatchObject({ permitted: false, refusal: 'above-ceiling' })
  })

  it('holds operator-surface tools to the operator surface whatever the offer', () => {
    const offer = offeredTools(['run_sql', 'lookup_memories'])
    expect(resolveToolPermit('run_sql', { sql: 'SELECT 1' }, { offer })).toMatchObject({ refusal: 'operator-surface-only' })
    expect(resolveToolPermit('lookup_memories', {}, { offer: OPERATOR_TOOL_OFFER })).toMatchObject({ refusal: 'operator-surface-only' })
    expect(resolveToolPermit('run_sql', { sql: 'SELECT 1' }, { offer, operatorSurface: true }).permitted).toBe(true)
  })

  it('holds lookup_pictures to the operator surface, as a read', () => {
    const offer = offeredTools(['lookup_pictures'])
    expect(resolveToolPermit('lookup_pictures', { owner: 'Mara' }, { offer })).toMatchObject({ refusal: 'operator-surface-only' })
    expect(resolveToolPermit('lookup_pictures', { owner: 'Mara' }, { offer, operatorSurface: true, effectCeiling: 'read' }).permitted).toBe(true)
  })

  it('refuses everything without an offer', () => {
    expect(resolveToolPermit('rng', {}, { offer: undefined })).toMatchObject({ permitted: false, refusal: 'no-offer' })
  })
})

describe('doc_open_document effect', () => {
  it('is a read only when a non-empty path is named', () => {
    expect(effectOfToolCall('doc_open_document', { path: 'Notes/a.md' })).toBe('read')
    expect(effectOfToolCall('doc_open_document', { uri: 'qtap://general/Notes/a.md' })).toBe('read')
  })

  it('is a write for a path-less uri, a blank path, or no path', () => {
    expect(effectOfToolCall('doc_open_document', { uri: 'qtap://general' })).toBe('write')
    expect(effectOfToolCall('doc_open_document', { uri: 'qtap://general/' })).toBe('write')
    expect(effectOfToolCall('doc_open_document', { path: '  ' })).toBe('write')
    expect(effectOfToolCall('doc_open_document', {})).toBe('write')
  })

  it('is a write when the uri does not parse', () => {
    expect(effectOfToolCall('doc_open_document', { uri: 'qtap:///a.md' })).toBe('write')
  })

  it('is a write when a path is named with create, which may make the document', () => {
    expect(effectOfToolCall('doc_open_document', { path: 'Notes/a.md', create: true })).toBe('write')
    expect(effectOfToolCall('doc_open_document', { uri: 'qtap://general/Notes/a.md', create: true })).toBe('write')
    expect(effectOfToolCall('doc_open_document', { path: 'Notes/a.md', create: false })).toBe('read')
  })
})
