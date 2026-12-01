/**
 * One door to the system share sheet.
 *
 * Sharing has three routes (the Electron shell's `window.quilltap.share`, the
 * browser's `navigator.share`, or none), a browser quirk that needs a second
 * press, and a rule that a Share control is hidden wherever it cannot work.
 * `lib/share-utils.ts` holds all of that; components reach it through the
 * `useShare` hook. A second caller of the raw APIs would show a button that
 * does nothing in the shell, or skip the bridge and fail there outright.
 */

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SCAN_DIRS = ['app', 'components', 'hooks', 'lib']
const DOOR = path.join('lib', 'share-utils.ts')

const RAW_SHARE = /navigator\s*\??\.\s*(share|canShare)\b|quilltap\s*[?!]?\s*\.\s*share\b/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      walk(full, out)
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

describe('share chokepoint', () => {
  it('no file but lib/share-utils.ts touches navigator.share or the shell bridge share', () => {
    const offenders: string[] = []
    for (const dir of SCAN_DIRS) {
      for (const file of walk(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file)
        if (rel === DOOR) continue
        const lines = fs.readFileSync(file, 'utf8').split('\n')
        lines.forEach((line, i) => {
          if (RAW_SHARE.test(line)) offenders.push(`${rel}:${i + 1}`)
        })
      }
    }
    expect(offenders).toEqual([])
  })

  it('the door itself still holds both routes', () => {
    const source = fs.readFileSync(path.join(ROOT, DOOR), 'utf8')
    expect(source).toMatch(/quilltap!?\.share/)
    expect(source).toMatch(/navigator\.share/)
  })
})
