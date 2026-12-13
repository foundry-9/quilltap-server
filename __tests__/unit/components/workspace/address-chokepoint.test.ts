/**
 * @jest-environment node
 *
 * The address door (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.2; "The workspace address" in docs/developer/rules/frontend.md).
 *
 * `history.replaceState` and `history.pushState` are called only by
 * `WorkspaceAddress`, which writes the tab in front's `/workspace?open=…`
 * address. A second writer would fight it for the address bar, and a
 * `pushState` would add the Back entries the workspace promises not to add.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']

const ADDRESS_WRITER = 'components/workspace/WorkspaceAddress.tsx'

const HISTORY_WRITE = /\bhistory\s*\.\s*(?:replaceState|pushState)\b/

let files: SourceFile[]

beforeAll(() => {
  files = readSourceFiles({ roots: ROOTS })
})

describe('the address door', () => {
  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(2000)
    expect(files.map((f) => f.rel)).toContain(ADDRESS_WRITER)
  })

  it('catches what it should', () => {
    expect(HISTORY_WRITE.test("window.history.replaceState(null, '', url)")).toBe(true)
    expect(HISTORY_WRITE.test('history.pushState(state, "", url)')).toBe(true)
    expect(HISTORY_WRITE.test('window.history.back()')).toBe(false)
  })

  it('writes the history only in WorkspaceAddress', () => {
    const writers = files.filter((f) => HISTORY_WRITE.test(stripComments(f.text))).map((f) => f.rel)
    expect(writers).toEqual([ADDRESS_WRITER])
  })
})
