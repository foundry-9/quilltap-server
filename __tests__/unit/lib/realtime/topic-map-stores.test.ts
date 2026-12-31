/**
 * A store that is made, renamed, frozen or unfrozen joins or leaves the lists that
 * offer stores, in every window (#1512): the topic the server publishes then reaches
 * them all, and a change of what is in one store reaches none of them.
 */

import { queryKeys } from '@/lib/query/keys'
import { ALL_REALTIME_PREFIXES, queryKeysForTopic } from '@/lib/realtime/topic-map'

const reaches = (prefixes: readonly (readonly unknown[])[], key: readonly unknown[]) =>
  prefixes.some((prefix) => prefix.every((part, i) => key[i] === part))

const CHOICES = {
  'the albums of the Photos page': queryKeys.photos.albums(),
  'the stores an item\'s picture may be saved to': queryKeys.photos.saveTargets('/api/v1/wardrobe/x?action=save-targets'),
  'the custom tools': queryKeys.customTools.byChat('c1'),
  'the document picker': queryKeys.documents.accessibleStores(),
  'a chat\'s albums': queryKeys.chats.photoAlbums('c1'),
  'a chat\'s document picker': queryKeys.chats.accessibleStores('c1', true),
  'a chat\'s group stores': queryKeys.chats.groupStores('c1'),
  'a group\'s linked stores': queryKeys.groups.stores('g1'),
  'what a search answered': queryKeys.uiSearch.results('lamp', ['documents']),
  'the store list': queryKeys.mountPoints.list(),
}

it.each(Object.entries(CHOICES))('%s is read again when the set of stores or a switch changes, and when the socket comes back', (_what, key) => {
  expect(reaches(queryKeysForTopic('mountPoints'), key)).toBe(true)
  expect(reaches(ALL_REALTIME_PREFIXES, key)).toBe(true)
})

it.each(Object.entries(CHOICES).filter(([what]) => what !== 'the store list'))('%s stays when a file in a store changes', (_what, key) => {
  expect(reaches(queryKeysForTopic('mountPoints', 's1'), key)).toBe(false)
})

it.each([queryKeys.chats.state('c1'), queryKeys.chats.recentDocuments('c1'), queryKeys.chats.gallery('c1'), queryKeys.groups.detail('g1')])(
  '%j has nothing to do with it', (...key) => {
    expect(reaches(queryKeysForTopic('mountPoints'), key)).toBe(false)
  })
