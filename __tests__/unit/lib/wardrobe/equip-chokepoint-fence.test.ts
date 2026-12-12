/**
 * The wear ledger's chokepoint fence.
 *
 * `chats.setEquippedOutfit` is the physical slot write; every "put something
 * on" path must reach it through `wardrobeWear.commitEquippedOutfit`, which
 * diffs against the prior slots and credits the wears. A direct caller would
 * dress a character without the ledger ever hearing of it. The only
 * sanctioned caller is the chokepoint itself.
 *
 * @jest-environment node
 */

import fs from 'fs'
import path from 'path'
import { readSourceFiles } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SCAN_DIRS = ['lib', 'app']
const SANCTIONED = new Set([
  // The definition.
  'lib/database/repositories/chats.repository.ts',
  // The chokepoint.
  'lib/database/repositories/wardrobe-wear.repository.ts',
])

describe('equip chokepoint fence', () => {
  it('no code outside the chokepoint calls setEquippedOutfit(', () => {
    const offenders = readSourceFiles({ roots: SCAN_DIRS, includeTests: true, exclude: [/(^|\/)__tests__\//] })
      .filter(({ rel }) => !SANCTIONED.has(rel))
      .filter(({ text }) => text.includes('setEquippedOutfit('))
      .map(({ rel }) => rel)

    expect(offenders).toEqual([])
  })

  it('the chokepoint is a buffered write in the job child', () => {
    const proxy = fs.readFileSync(
      path.join(ROOT, 'lib/repositories/method-classification.ts'),
      'utf8',
    )
    expect(proxy).toMatch(/'wardrobeWear\.commitEquippedOutfit':\s*'write'/)
  })
})
