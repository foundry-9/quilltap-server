/**
 * The recorder of the editor's second pin (5.0 spec 2 §5.7): what React's
 * editor saves after an action.
 *
 * The first pin (`lexical-pin.test.ts`) holds the Markdown conversion and a
 * typed letter. This one holds the commands. It mounts a real Lexical editor
 * with the plugins Document Mode mounts (rich text, lists, check lists,
 * tables, the Markdown shortcuts with the composer's transformers, and the
 * formatting commands), puts the caret where each scenario of `./actions.ts`
 * says, performs its actions through the commands the keyboard and the
 * toolbar dispatch, and records the Markdown the bridge then saves.
 *
 * Two things stand in for the browser. While a step runs, `window.event` is a
 * key event, as it is whenever a real key is handled: without it Lexical takes
 * each update's selection from the DOM, and jsdom's DOM selection, which
 * follows no layout, jumps to the start of the document when a node is
 * redrawn. For the same reason `selectionchange` is kept from the editor: a
 * browser's follows the caret the editor just set, jsdom's does not, and the
 * editor would take the typing format from wherever it landed. And a Range
 * answers where it is, with nothing.
 *
 * The record is `web/src/app/editor/pin/lexical-actions.json`. The Angular
 * editor's spec performs the same actions and must save the same bytes, or
 * name the scenario in its table of departures. This test fails when the
 * record is stale; `UPDATE_EDITOR_PIN=1 npx jest editor-pin` rewrites it.
 *
 * Deleted at cutover (C3) with the first recorder.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { PIN_SCENARIOS, type PinScenario } from './actions'
import { load, mount, perform, savedMarkdown, standInForTheBrowser } from './react-driver'

const RECORD_PATH = join(process.cwd(), 'web/src/app/editor/pin/lexical-actions.json')

interface ActionRecord extends PinScenario {
  saved: string
}

async function record(scenario: PinScenario): Promise<ActionRecord> {
  const { editor, unmount } = mount()
  try {
    await load(editor, scenario.md)
    for (const action of scenario.actions) await perform(editor, action)
    return { ...scenario, saved: savedMarkdown(editor) }
  } finally {
    unmount()
  }
}

describe('the action pin (recorded from the Lexical editor)', () => {
  beforeAll(standInForTheBrowser)

  it('has a unique name for every scenario', () => {
    const names = PIN_SCENARIOS.map((scenario) => scenario.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('matches the record the Angular editor is held to', async () => {
    const records: ActionRecord[] = []
    for (const scenario of PIN_SCENARIOS) {
      try {
        records.push(await record(scenario))
      } catch (error) {
        throw new Error(`${scenario.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const fresh = `${JSON.stringify(records, null, 2)}\n`
    if (process.env.UPDATE_EDITOR_PIN === '1') writeFileSync(RECORD_PATH, fresh)
    expect(readFileSync(RECORD_PATH, 'utf8')).toBe(fresh)
  }, 120_000)
})
