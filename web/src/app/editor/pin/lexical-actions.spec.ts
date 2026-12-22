/**
 * The second pin: after an action, this editor saves what React's saves.
 *
 * `lexical-actions.json` is recorded from the Lexical editor with React's
 * plugins (`__tests__/unit/editor-pin/lexical-actions.test.tsx`): a starting
 * document with a caret, the keys, typing, toolbar commands or paste made on
 * it, and the Markdown saved after. Each is replayed here on the ProseMirror
 * editor, with the plugins `rich-editor.ts` binds, and must save the same
 * bytes.
 *
 * Where this editor is meant to differ, the scenario is named in
 * `DEPARTURES` with what it saves and why; a scenario listed there that
 * stops differing fails, so the table cannot go stale.
 */

import type { Command } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'

import {
  indentListItem,
  insertBulletList,
  insertNumberedList,
  outdentListItem,
  setBlockquote,
  setHeading,
  toggleCodeBlock,
  toggleFormat,
} from '../commands'
import { undoKey } from '../editor-plugins'
import { markdownOf, press, type, viewOf } from '../spec-harness'

import RECORD from './lexical-actions.json'

type Action = { type: string } | { key: string } | { command: string } | { paste: string } | { undo: true }

interface Scenario {
  name: string
  md: string
  actions: Action[]
  saved: string
}

const SCENARIOS = RECORD as Scenario[]

const COMMANDS: Record<string, Command> = {
  bold: toggleFormat('bold'),
  italic: toggleFormat('italic'),
  code: toggleFormat('code'),
  strikethrough: toggleFormat('strikethrough'),
  bullet: insertBulletList,
  number: insertNumberedList,
  quote: setBlockquote,
  h1: setHeading('h1'),
  h2: setHeading('h2'),
  h3: setHeading('h3'),
  codeBlock: toggleCodeBlock,
  indent: indentListItem,
  outdent: outdentListItem,
}

/**
 * Where this editor saves something else on purpose: the scenario, what it
 * saves here, and why.
 */
const DEPARTURES: Record<string, { saves: string; why: string }> = {
  'type a heading in a table cell': {
    saves: '| # a | b   |\n| --- | --- |\n| c   | d   |',
    why:
      'React makes a heading inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a list marker in a table cell': {
    saves: '| - a | b   |\n| --- | --- |\n| c   | d   |',
    why:
      'React makes a list inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a quote marker in a table cell': {
    saves: '| > a | b   |\n| --- | --- |\n| c   | d   |',
    why:
      'React makes a quote inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a number marker in a table cell': {
    saves: '| 1. a | b   |\n| ---- | --- |\n| c    | d   |',
    why:
      'React makes a list inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a star marker in a table cell': {
    saves: '| * a | b   |\n| --- | --- |\n| c   | d   |',
    why:
      'React makes a list inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a plus marker in a table cell': {
    saves: '| + a | b   |\n| --- | --- |\n| c   | d   |',
    why:
      'React makes a list inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a check box in a table cell': {
    saves: '| [ ] a | b   |\n| ----- | --- |\n| c     | d   |',
    why:
      'React makes a check list inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a fence and a space in a table cell': {
    saves: '| ``` a | b   |\n| ----- | --- |\n| c     | d   |',
    why:
      'React makes a code block inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'type a fence and Enter in a table cell': {
    saves: '| ```  | b   |\n| ---- | --- |\n| c    | d   |',
    why:
      'React makes a code block inside the cell, which a Markdown table cannot hold, so it is saved as plain text and the marker is lost. A cell here holds paragraphs only, so the marker stays as the text that was typed.',
  },
  'bullet button on a blank line between two lists, then type': {
    saves: '- a\n- x\n- b',
    why:
      'In React the blank line becomes an item of the list and the caret is left in the last item of that list, so the next character goes there and not where the writer was. Here the caret stays in the item that was made.',
  },
}

function perform(view: EditorView, action: Action): void {
  if ('type' in action) {
    type(view, action.type)
  } else if ('key' in action) {
    const [name, shifted] = action.key.startsWith('Shift-') ? [action.key.slice(6), true] : [action.key, false]
    press(view, name, { shiftKey: shifted })
  } else if ('command' in action) {
    COMMANDS[action.command](view.state, view.dispatch, view)
  } else if ('undo' in action) {
    undoKey(view.state, view.dispatch, view)
  } else {
    // The view's own paste path, as a browser's paste event takes it.
    view.pasteText(action.paste, new Event('paste') as ClipboardEvent)
  }
}

function replay(scenario: Scenario): string {
  const view = viewOf(scenario.md)
  try {
    for (const action of scenario.actions) perform(view, action)
    view.state.doc.check()
    return markdownOf(view.state.doc)
  } finally {
    view.destroy()
  }
}

describe('the action pin: after an action this editor saves what the Lexical editor saves', () => {
  it('has a record to hold to', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(500)
  })

  it('names only scenarios that exist as departures', () => {
    const names = new Set(SCENARIOS.map((scenario) => scenario.name))
    expect(Object.keys(DEPARTURES).filter((name) => !names.has(name))).toEqual([])
  })

  for (const scenario of SCENARIOS) {
    const departure = DEPARTURES[scenario.name]
    if (departure) {
      it(`departs, as declared: ${scenario.name}`, () => {
        expect(departure.saves).not.toBe(scenario.saved)
        expect(replay(scenario)).toBe(departure.saves)
      })
    } else {
      it(scenario.name, () => {
        expect(replay(scenario)).toBe(scenario.saved)
      })
    }
  }
})
