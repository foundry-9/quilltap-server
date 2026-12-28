/**
 * The name roster's fence: a scan for people goes through
 * `lib/chat/name-roster.ts`. A matcher built per person lets "Marie" claim the
 * first word of "Marie Red Cloud", which is how two characters who share part
 * of a name came to be mistaken for each other.
 */

import { defineFence } from '../../../helpers/fence'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

defineFence({
  name: 'name matchers',
  door: "the name roster (lib/chat/name-roster.ts) to find people's names in text",
  roots: ['lib', 'server', 'web/src'],
  sees: ['lib/chat/name-roster.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /buildNameMatcher\(/,
  allowed: {
    'lib/chat/name-roster.ts': 'the door itself',
    'lib/chat/name-mentions.ts': 'defines the matcher the door builds',
    'lib/atlas/match.ts': "the roster's twin for things that are not people",
    'lib/chat/mention-markers.ts': 'places a name the server has already read, with the longer names around it',
  },
  catches: ['const matcher = buildNameMatcher(character.name, options)'],
  passes: ['const roster = buildNameRoster(people)', 'type Build = typeof buildNameMatcher'],
})

it('every scan that reads people’s names in text asks the roster whose they are', () => {
  const readers = [
    'lib/chat/context/referent-ledger.ts',
    'lib/chat/absent-mentions.ts',
    'lib/chat/turn-manager/skip-signal.ts',
    'lib/memory/about-character-resolution.ts',
    'lib/services/scene-picture/prepare.ts',
  ]
  const users = readSourceFiles({ roots: readers })
    .filter(({ text }) => stripComments(text).includes("from '@/lib/chat/name-roster'"))
    .map(({ rel }) => rel)
  expect(users).toEqual([...readers].sort())
})
