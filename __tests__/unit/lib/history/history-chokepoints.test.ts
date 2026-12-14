/**
 * @jest-environment node
 *
 * The running history and scene closing keep three doors
 * (docs/developer/features/complete/scene-closing-and-history.md):
 *
 *  - only `lib/history/` and `lib/scene-close/` write the three history
 *    tables (backup restore writes rows back, and the repositories are the
 *    tables' own code);
 *  - only `lib/scene-close/` writes the close ledger (restore and import put
 *    rows back);
 *  - on the prompt path, only the standing-facts module reads `standing.md`.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const files = readSourceFiles({
  roots: ['lib', 'app', 'components', 'hooks'],
  extensions: ['.ts', '.tsx'],
  includeTests: false,
  exclude: [/(^|\/)__tests__\//],
})

const WRITE = '(create|update|delete|set|mark|upsert|clear)[A-Za-z]*\\('

function offenders(repoKeys: string[], allowed: string[]): string[] {
  const pattern = new RegExp(`\\.(${repoKeys.join('|')})\\.${WRITE}`)
  return files
    .filter(({ rel }) => !allowed.some(prefix => rel.startsWith(prefix)))
    .filter(({ text }) => pattern.test(text))
    .map(({ rel }) => rel)
}

describe('history and scene-close chokepoints', () => {
  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('only lib/history/ and lib/scene-close/ write the history tables', () => {
    expect(offenders(['histories', 'historyFilings', 'historySweepCursors'], [
      'lib/history/',
      'lib/scene-close/',
      'lib/database/repositories/',
      'lib/backup/restore/',
    ])).toEqual([])
  })

  it('only lib/scene-close/ writes the close ledger', () => {
    expect(offenders(['chatSceneCloses'], [
      'lib/scene-close/',
      'lib/database/repositories/',
      'lib/backup/restore/',
      'lib/import/quilltap-import/',
    ])).toEqual([])
  })

  it('on the prompt path only the standing-facts module reads standing.md', () => {
    const readers = files
      .filter(({ rel }) => rel.startsWith('lib/chat/') || rel.startsWith('lib/services/') || rel.startsWith('lib/memory/'))
      .filter(({ text }) => /HISTORY_STANDING_PATH|standing\.md/.test(text))
      .map(({ rel }) => rel)
    expect(readers).toEqual(['lib/chat/context/standing-facts.ts'])
  })
})
