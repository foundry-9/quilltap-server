/**
 * One door to the system share sheet.
 *
 * Sharing has three routes (the Electron shell's `window.quilltap.share`, the
 * browser's `navigator.share`, or none), a browser quirk that needs a second
 * press, and a rule that a Share control is hidden wherever it cannot work.
 * `lib/share-utils.ts` holds all of that; components reach it through the share
 * service (`web/src/app/ui/share.ts`). A second caller of the raw APIs would
 * show a button that does nothing in the shell, or skip the bridge and fail
 * there outright.
 */

import { readSourceFiles } from '../../helpers/source-tree'

const SCAN_DIRS = ['server', 'web/src', 'lib']
const DOOR = 'lib/share-utils.ts'

const RAW_SHARE = /navigator\s*\??\.\s*(share|canShare)\b|quilltap\s*[?!]?\s*\.\s*share\b/

describe('share chokepoint', () => {
  it('no file but lib/share-utils.ts touches navigator.share or the shell bridge share', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: SCAN_DIRS, includeTests: true })) {
      if (rel === DOOR) continue
      text.split('\n').forEach((line, i) => {
        if (RAW_SHARE.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('the door itself still holds both routes', () => {
    const source = readSourceFiles({ roots: [DOOR] })[0].text
    expect(source).toMatch(/quilltap!?\.share/)
    expect(source).toMatch(/navigator\.share/)
  })
})
