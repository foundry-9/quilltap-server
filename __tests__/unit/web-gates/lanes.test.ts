/**
 * `web/port/lanes.json` assigns every React UI file to exactly one owner
 * (Quilltap 5.0 port; spec 3 §4.1): a lane, a foundation phase of spec 2, or
 * `notPorted` with a reason. "Everything 4.21 has" (D10) needs a list that
 * cannot leak: a file nobody owns is a screen nobody ports. A new React file
 * (a fix under the freeze may add one) fails here until it is assigned.
 */

import { TAB_KINDS } from '@/lib/workspace/types'
import { checkLanes, filesOf, isAssignable, type LanesFile, NOT_PORTED, pathPattern, readLanes } from '../../../scripts/lib/port-lanes'
import { listSourceFiles, REPO_ROOT } from '../../helpers/source-tree'

const lanes = readLanes(REPO_ROOT)
const tracked = listSourceFiles({ roots: lanes.roots, extensions: [''], includeTests: true })

describe('web/port/lanes.json', () => {
  const problems = checkLanes(lanes, tracked)

  it('covers the React UI', () => {
    expect(lanes.roots).toEqual(['components', 'hooks', 'lib/hooks', 'app'])
    expect(tracked.filter((file) => isAssignable(file, lanes.roots)).length).toBeGreaterThan(1000)
  })

  it('leaves no file unassigned', () => {
    expect(problems.unassigned).toEqual([])
  })

  it('assigns no file twice', () => {
    expect(problems.twice).toEqual([])
  })

  it('names no path that matches nothing', () => {
    expect(problems.stale).toEqual([])
  })

  it('names only lanes and foundation phases, gives every notPorted path a reason, and no Angular folder two owners', () => {
    expect(problems.shape).toEqual([])
  })

  it('has every lane of spec 3, and each ports something and writes somewhere', () => {
    for (let n = 1; n <= 32; n++) {
      const id = `L${n}`
      expect(lanes.owners[id]).toBeDefined()
      expect(filesOf(lanes, id, tracked).length).toBeGreaterThan(0)
      expect(lanes.owners[id].angular.length).toBeGreaterThan(0)
    }
  })

  it('gives every tab kind a lane that writes its folder', () => {
    const written = new Set(Object.values(lanes.owners).flatMap((owner) => owner.angular))
    const missing = TAB_KINDS.filter((kind) => !written.has(`web/src/app/surfaces/${kind}`))
    expect(missing).toEqual([])
  })

  it('assigns the places the spec names', () => {
    const ownerOf = (file: string) =>
      Object.entries(lanes.assign).find(([, paths]) => paths.some((p) => pathPattern(p).test(file)))?.[0] ??
      (lanes.notPorted.some((entry) => pathPattern(entry.path).test(file)) ? NOT_PORTED : null)
    expect(ownerOf('components/homepage/HomeView.tsx')).toBe('L1')
    expect(ownerOf('app/salon/[id]/SalonView.tsx')).toBe('L3')
    expect(ownerOf('components/ui/BaseModal.tsx')).toBe('A4')
    expect(ownerOf('lib/hooks/use-profiles.ts')).toBe('A3')
    expect(ownerOf('app/characters/page.tsx')).toBe(NOT_PORTED)
    expect(ownerOf('web/src/styles/qt-components/_index.css')).toBe(NOT_PORTED)
  })
})

describe('the completeness check, on planted files', () => {
  const small: LanesFile = {
    roots: ['components', 'app'],
    owners: { L1: { title: 'Home', angular: ['web/src/app/surfaces/home'] }, L2: { title: 'List', angular: ['web/src/app/surfaces/salon-list'] } },
    assign: { L1: ['components/homepage/**'], L2: ['components/chat/ChatCard.tsx'] },
    notPorted: [{ path: 'app/chats/**', reason: 'Legacy alias dropped by decision D17.' }],
  }
  const files = ['components/homepage/HomeView.tsx', 'components/chat/ChatCard.tsx', 'app/chats/page.tsx']
  const clean = { unassigned: [], twice: [], stale: [], shape: [] }

  it('passes when every file has one owner', () => {
    expect(checkLanes(small, files)).toEqual(clean)
  })

  it('fails on a file nobody owns', () => {
    expect(checkLanes(small, [...files, 'components/chat/NewThing.tsx']).unassigned).toEqual(['components/chat/NewThing.tsx'])
  })

  it('fails on a file two owners claim', () => {
    const doubled = { ...small, assign: { ...small.assign, L2: ['components/chat/ChatCard.tsx', 'components/homepage/HomeView.tsx'] } }
    expect(checkLanes(doubled, files).twice).toEqual([
      'components/homepage/HomeView.tsx: L1 (components/homepage/**) and L2 (components/homepage/HomeView.tsx)',
    ])
  })

  it('fails on a path that matches nothing, a notPorted path with no reason, an unknown owner and a shared folder', () => {
    expect(checkLanes({ ...small, assign: { ...small.assign, L1: ['components/homepage/**', 'components/gone/**'] } }, files).stale).toEqual([
      'L1: components/gone/** matches no file',
    ])
    expect(checkLanes({ ...small, notPorted: [{ path: 'app/chats/**', reason: '' }] }, files).shape).toEqual(['notPorted app/chats/** has no reason'])
    expect(checkLanes({ ...small, owners: { ...small.owners, L40: { title: '?', angular: [] } } }, files).shape).toHaveLength(1)
    const shared = { ...small, owners: { ...small.owners, L2: { title: 'List', angular: ['web/src/app/surfaces/home'] } } }
    expect(checkLanes(shared, files).shape).toEqual(['web/src/app/surfaces/home is written by L1 and L2'])
  })

  it('does not ask for a test to be assigned, and reads a bracketed folder literally', () => {
    expect(checkLanes(small, [...files, 'components/chat/__tests__/ChatCard.test.tsx', 'components/chat/ChatCard.test.tsx'])).toEqual(clean)
    expect(pathPattern('app/aurora/[id]/**').test('app/aurora/[id]/CharacterPage.tsx')).toBe(true)
    expect(pathPattern('app/aurora/[id]/**').test('app/aurora/i/CharacterPage.tsx')).toBe(false)
    expect(pathPattern('components/chat/*').test('components/chat/hooks/x.ts')).toBe(false)
  })
})
