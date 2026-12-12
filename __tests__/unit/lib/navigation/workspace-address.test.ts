/**
 * The workspace address in both directions: `workspaceAddressFor` writes the
 * `/workspace?open=…` form for a tab, and `parseWorkspaceIntent` reads it back
 * to the same tab. One-shot extras are read, never written.
 */

import {
  findStandaloneDocumentTab,
  parseWorkspaceIntent,
  workspaceAddressFor,
} from '@/lib/navigation/workspace-address'
import { tabIdentity } from '@/lib/workspace/workspace-reducer'
import { TAB_KINDS, type TabKind, type WorkspaceTab } from '@/lib/workspace/types'

/** A sample payload for every kind, in the form the parser produces. */
const SAMPLE_PAYLOADS: Record<TabKind, unknown> = {
  home: undefined,
  salon: { chatId: 'chat-1' },
  'salon-list': undefined,
  terminal: { chatId: 'chat-1', sessionId: 'session-1' },
  document: { chatId: 'chat-1', chatDocumentId: 'doc-row-1' },
  aurora: { groupId: 'group-1' },
  prospero: { projectId: 'project-1' },
  scriptorium: { storeId: 'store-1' },
  settings: { section: 'connections', q: 'anthropic' },
  files: undefined,
  photos: undefined,
  scenarios: undefined,
  brahma: undefined,
  wardrobe: { characterId: 'char-1' },
  inventory: { characterId: 'char-1', projectId: 'project-1' },
  atlas: { projectId: 'project-1' },
  profile: undefined,
  about: undefined,
  'generate-image': undefined,
  'document-standalone': {
    docKey: 'document_store:store-1:Notes/Plot & Pacing.md',
    scope: 'document_store',
    mountPoint: 'store-1',
    filePath: 'Notes/Plot & Pacing.md',
  },
  'character-new': undefined,
  character: { characterId: 'char-1', section: 'prompts' },
  'settings-wizard': undefined,
  'custom-tools': { mountPointId: 'store-1', path: 'tools/dice.json' },
  'theme-editor': { draftId: 'draft-1' },
  'theme-specimens': undefined,
  'search-replace': undefined,
}

function parseAddress(address: string) {
  const query = address.includes('?') ? address.slice(address.indexOf('?') + 1) : ''
  return parseWorkspaceIntent(new URLSearchParams(query))
}

describe('workspaceAddressFor / parseWorkspaceIntent', () => {
  it.each(TAB_KINDS.map((kind) => [kind]))('round-trips a %s tab', (kind) => {
    const tab = { kind, payload: SAMPLE_PAYLOADS[kind] }
    const address = workspaceAddressFor(tab)
    expect(address.startsWith('/workspace?open=')).toBe(true)

    const intent = parseAddress(address)
    expect(intent).not.toBeNull()
    expect(intent!.kind).toBe(kind)
    expect(tabIdentity({ kind: intent!.kind as TabKind, payload: intent!.payload })).toBe(tabIdentity(tab))
    // Same payload, ignoring keys the parser leaves undefined.
    expect(JSON.parse(JSON.stringify(intent!.payload ?? null))).toEqual(
      JSON.parse(JSON.stringify(tab.payload ?? null)),
    )
  })

  it('round-trips a settings tab that opens the Tasks Queue filtered to a kind', () => {
    const tab = { kind: 'settings' as const, payload: { section: 'tasks-queue', kind: 'memory' } }
    const address = workspaceAddressFor(tab)
    expect(new URLSearchParams(address.split('?')[1]).get('kind')).toBe('memory')

    const intent = parseAddress(address)
    expect(intent?.kind).toBe('settings')
    expect(JSON.parse(JSON.stringify(intent!.payload))).toEqual(tab.payload)
  })

  it('never writes a one-shot extra', () => {
    for (const kind of TAB_KINDS) {
      const address = workspaceAddressFor({ kind, payload: SAMPLE_PAYLOADS[kind] })
      const params = new URLSearchParams(address.split('?')[1] ?? '')
      expect(params.has('msg')).toBe(false)
      expect(params.has('action')).toBe(false)
      expect(params.get('open')).not.toBe('new-chat')
    }
  })

  it('answers /workspace for nothing reopenable', () => {
    expect(workspaceAddressFor(null)).toBe('/workspace')
    expect(
      workspaceAddressFor({ kind: 'document-standalone', payload: { docKey: 'blank', scope: 'general', mountPoint: null } }),
    ).toBe('/workspace')
    expect(workspaceAddressFor({ kind: 'salon', payload: {} })).toBe('/workspace')
    expect(workspaceAddressFor({ kind: 'character', payload: undefined })).toBe('/workspace')
  })

  it('leaves out a standalone document cached title and an empty store', () => {
    expect(
      workspaceAddressFor({
        kind: 'document-standalone',
        payload: { docKey: 'k', scope: 'general', mountPoint: null, filePath: 'a.md', displayTitle: 'A' },
      }),
    ).toBe('/workspace?open=document-standalone&scope=general&filePath=a.md')
  })
})

describe('parseWorkspaceIntent', () => {
  it('reads the one-shot extras', () => {
    expect(parseWorkspaceIntent(new URLSearchParams('open=salon&chatId=c1&msg=m1'))).toEqual({
      kind: 'salon',
      payload: { chatId: 'c1' },
      extras: { msg: 'm1', action: undefined },
    })
    expect(parseWorkspaceIntent(new URLSearchParams('open=character&characterId=a&action=chat'))?.extras.action).toBe('chat')
  })

  it('reads open=new-chat as the modal', () => {
    expect(parseWorkspaceIntent(new URLSearchParams('open=new-chat&projectId=p1&autonomous=1'))).toMatchObject({
      kind: 'new-chat',
      payload: { projectId: 'p1', characterId: undefined, autonomous: true },
    })
  })

  it('maps the retired character kinds and their ?tab= onto the character page', () => {
    expect(parseWorkspaceIntent(new URLSearchParams('open=character-edit&characterId=a&tab=system-prompts'))).toMatchObject({
      kind: 'character',
      payload: { characterId: 'a', section: 'prompts' },
    })
  })

  it('reads an inventory projectId and a document chatDocumentId', () => {
    expect(parseWorkspaceIntent(new URLSearchParams('open=inventory&projectId=p1'))?.payload).toEqual({ projectId: 'p1' })
    expect(parseWorkspaceIntent(new URLSearchParams('open=document&chatId=c1&chatDocumentId=d1'))?.payload).toEqual({
      chatId: 'c1',
      chatDocumentId: 'd1',
    })
  })

  it('names no intent without open, for an unknown kind, or without a required id', () => {
    expect(parseWorkspaceIntent(new URLSearchParams(''))).toBeNull()
    expect(parseWorkspaceIntent(new URLSearchParams('open=bogus'))).toBeNull()
    expect(parseWorkspaceIntent(new URLSearchParams('open=salon'))).toBeNull()
    expect(parseWorkspaceIntent(new URLSearchParams('open=character'))).toBeNull()
  })
})

describe('findStandaloneDocumentTab', () => {
  const tab = (id: string, payload: unknown): WorkspaceTab => ({ id, kind: 'document-standalone', payload, title: id })

  it('matches by scope, store and path, not by key', () => {
    const tabs = {
      a: tab('a', { docKey: 'minted-uuid', scope: 'document_store', mountPoint: 'm1', filePath: 'x.md' }),
      b: tab('b', { docKey: 'other', scope: 'document_store', mountPoint: 'm2', filePath: 'x.md' }),
    }
    expect(
      findStandaloneDocumentTab(tabs, { docKey: 'document_store:m1:x.md', scope: 'document_store', mountPoint: 'm1', filePath: 'x.md' })?.id,
    ).toBe('a')
    expect(
      findStandaloneDocumentTab(tabs, { docKey: 'k', scope: 'general', mountPoint: null, filePath: 'x.md' }),
    ).toBeNull()
  })
})
