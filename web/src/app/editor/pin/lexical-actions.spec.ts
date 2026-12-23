/**
 * The second pin: after an action, this editor saves what React's saves.
 *
 * `lexical-actions.json` is recorded from the Lexical editor with React's
 * plugins (`__tests__/unit/editor-pin/lexical-actions.test.tsx`): a starting
 * document with a caret, the keys, typing, toolbar commands or paste made on
 * it, and the Markdown saved after. Each is replayed here on the editor
 * `qt-rich-editor` mounts (`lexical-mount.ts`, as a document's editor, with
 * the formatting commands), by the driver the recorder itself uses
 * (`lexical-driver.ts`), and must save the same bytes.
 *
 * No scenario is excepted: the two are one editor, mounted twice.
 */

import { registerFormattingCommands } from '@/lib/editor/lexical/plugins/formatting-commands'

import { EDITOR_TRANSFORMERS, mountLexical } from '../lexical-mount'

import RECORD from './lexical-actions.json'
import { load, perform, savedMarkdown, standInForTheBrowser, type PinAction } from './lexical-driver'

interface Scenario {
  name: string
  md: string
  actions: PinAction[]
  saved: string
}

const SCENARIOS = RECORD as Scenario[]

async function replay(scenario: Scenario): Promise<string> {
  const element = document.createElement('div')
  element.contentEditable = 'true'
  document.body.appendChild(element)
  const mount = mountLexical(element, {
    namespace: 'action-pin',
    editable: true,
    tables: true,
    onError: (error) => {
      throw error
    },
    plugins: [registerFormattingCommands],
  })
  try {
    await load(mount.editor, scenario.md, EDITOR_TRANSFORMERS)
    for (const action of scenario.actions) await perform(mount.editor, action)
    return savedMarkdown(mount.editor, EDITOR_TRANSFORMERS)
  } finally {
    mount.dispose()
    element.remove()
  }
}

describe('the action pin: after an action this editor saves what the Lexical editor saves', () => {
  beforeAll(standInForTheBrowser)

  it('has a record to hold to', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(500)
  })

  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      expect(await replay(scenario)).toBe(scenario.saved)
    })
  }
})
