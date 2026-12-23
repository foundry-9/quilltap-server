/**
 * The random differential test of the editor, the set every run makes
 * (5.0 spec 2 §5.7).
 *
 * Each seed makes a made-up document and a list of actions
 * (`web/src/app/editor/pin/fuzz-model.ts`). React's mount of the Lexical
 * editor and the mount `qt-rich-editor` makes without React perform them side
 * by side, and after every action must hold the same tree, the same caret and
 * save the same Markdown (`./differential.tsx`). The two are one editor
 * mounted twice, so there is no table of departures: any difference is a
 * difference in how they are wired, and fails.
 *
 * `./explore.test.tsx` is the same test at any size, for a person.
 *
 * Deleted at cutover (C3) with the recorders.
 */

import { generate } from '../../../../web/src/app/editor/pin/fuzz-model'
import { standInForTheBrowser } from '../react-driver'

import { report, runSequence } from './differential'

const FIRST_SEED = 1
const SEEDS = 400
/** Sequences run again from an empty document: the document a new field opens on. */
const EMPTY_SEEDS = 150

describe('the random differential test: the Angular mount of the editor is wired as React\'s is', () => {
  beforeAll(standInForTheBrowser)

  it(`agrees over ${SEEDS} sequences, step by step`, async () => {
    const differences: string[] = []
    let steps = 0
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
      const result = await runSequence(generate(seed))
      steps += result.steps.length
      if (result.differsAt !== -1) differences.push(report(result))
    }
    expect(differences).toEqual([])
    // The generator still makes sequences worth the name.
    expect(steps).toBeGreaterThan(SEEDS * 5)
  }, 300_000)

  it(`agrees over ${EMPTY_SEEDS} sequences that start from an empty document`, async () => {
    const differences: string[] = []
    let steps = 0
    for (let seed = FIRST_SEED; seed < FIRST_SEED + EMPTY_SEEDS; seed++) {
      const result = await runSequence({ ...generate(seed), md: '' })
      steps += result.steps.length
      if (result.differsAt !== -1) differences.push(report(result))
    }
    expect(differences).toEqual([])
    expect(steps).toBeGreaterThan(EMPTY_SEEDS * 5)
  }, 300_000)
})
