/**
 * @jest-environment jsdom
 *
 * `tabActivationQueryKeys` (`lib/workspace/tab-refetch`); `queryKeys`
 * (`lib/query/keys`).
 */

import { tabActivationQueryKeys } from '@/lib/workspace/tab-refetch'
import { queryKeys } from '@/lib/query/keys'
import type { WorkspaceTab } from '@/lib/workspace/types'

describe('tabActivationQueryKeys', () => {
  const tab = (kind: WorkspaceTab['kind'], payload?: unknown): WorkspaceTab => ({
    id: 't1',
    kind,
    payload,
    title: 'x',
  })

  it('refreshes the home dashboard and the entities it summarizes', () => {
    expect(tabActivationQueryKeys(tab('home'))).toEqual([
      queryKeys.home.all,
      queryKeys.chats.lists,
      queryKeys.projects.all,
      queryKeys.characters.all,
    ])
  })

  it('uses the chats *list* prefix, never the all-chats prefix that would sweep per-chat detail/state', () => {
    for (const kind of ['home', 'salon-list'] as const) {
      const keys = tabActivationQueryKeys(tab(kind))
      expect(keys).toContainEqual(queryKeys.chats.lists)
      expect(keys).not.toContainEqual(queryKeys.chats.all)
    }
  })

  it('scopes character invalidation to the payload character', () => {
    expect(tabActivationQueryKeys(tab('character', { characterId: 'c9' }))).toEqual([
      queryKeys.characters.detail('c9'),
      queryKeys.characters.prompts('c9'),
      queryKeys.characters.subprompts('c9'),
      queryKeys.characters.photos('c9'),
      queryKeys.characters.stats('c9'),
      // A row hint reaches the character lists too (#786).
      queryKeys.characters.lists,
    ])
    expect(tabActivationQueryKeys(tab('character'))).toEqual([])
  })

  it('leaves live surfaces and unsaved-state editors alone', () => {
    for (const kind of [
      'salon',
      'terminal',
      'document',
      'document-standalone',
      'brahma',
      'character-new',
      'settings-wizard',
      'about',
    ] as const) {
      expect(tabActivationQueryKeys(tab(kind))).toEqual([])
    }
  })
})
