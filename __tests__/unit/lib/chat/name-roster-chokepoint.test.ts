/**
 * @jest-environment node
 *
 * The name roster's grep fence: a scan for people goes through
 * `lib/chat/name-roster.ts`. A matcher built per person lets "Marie" claim the
 * first word of "Marie Red Cloud", which is how two characters who share part
 * of a name came to be mistaken for each other.
 */

import { execFileSync } from 'child_process'
import path from 'path'

const ROOT = path.resolve(__dirname, '../../../..')

// No shell; `git grep` exits 1 when nothing matches, and any other failure is
// the test's to report.
function grep(pattern: string, dirs: string[]): string[] {
  try {
    const out = execFileSync('git', ['grep', '--untracked', '-lE', pattern, '--', ...dirs], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    return out.split('\n').filter(Boolean)
  } catch (error) {
    if ((error as { status?: number }).status === 1) return []
    throw error
  }
}

const SOURCE = ['lib/*.ts', 'app/*.ts', 'app/*.tsx', 'components/*.tsx', 'components/*.ts', 'hooks/*.ts']

it('only the roster, the Atlas matcher and the chip markers build a name matcher', () => {
  // The Atlas matcher is the roster's twin for things; the chip markers place
  // a name the server has already read, with the longer names around it.
  expect(grep('buildNameMatcher\\(', SOURCE).sort()).toEqual([
    'lib/atlas/match.ts',
    'lib/chat/mention-markers.ts',
    'lib/chat/name-mentions.ts',
    'lib/chat/name-roster.ts',
  ])
})

it('every scan that reads people’s names in text asks the roster whose they are', () => {
  const readers = [
    'lib/chat/context/referent-ledger.ts',
    'lib/chat/absent-mentions.ts',
    'lib/chat/turn-manager/skip-signal.ts',
    'lib/memory/about-character-resolution.ts',
    'lib/background-jobs/handlers/story-background.ts',
  ]
  const users = grep("from '@/lib/chat/name-roster'", SOURCE)
  for (const reader of readers) expect(users).toContain(reader)
})
