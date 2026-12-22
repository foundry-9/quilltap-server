/**
 * The editor pin's recorder (5.0 spec 2 §5.7).
 *
 * Drives today's Lexical editor, through the bridge the React app saves with
 * (`$importComposerMarkdown` / `$exportComposerMarkdown`, the four preserved
 * characters on, the shared node set), over the corpus in `./corpus.ts`, and
 * records for each document:
 *
 *  - `saved`: the Markdown the editor writes when the document is loaded and
 *    saved with nothing typed;
 *  - `resaved`: what it writes when that result is loaded and saved again
 *    (present only where the second save differs from the first);
 *  - `edited`: what it writes after one small edit, the letter `Z` added at
 *    the end of the document's first run of text (or, in a document with no
 *    text, typed into its first block).
 *
 * The record is `web/src/app/editor/pin/lexical-pin.json`. The Angular
 * editor's specs load it and must write the same bytes. This test fails when
 * the record is stale; `UPDATE_EDITOR_PIN=1 npx jest lexical-pin` rewrites it.
 *
 * The recorder and its record are deleted at cutover (C3), when the Angular
 * editor's own output becomes the fixture.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  $getRoot,
  $isElementNode,
  $isTabNode,
  $isTextNode,
  createEditor,
  type LexicalEditor,
  type LexicalNode,
  type TextNode,
} from 'lexical'
import { registerRichText } from '@lexical/rich-text'

import { COMPOSER_NODES } from '@/components/chat/lexical/nodes'
import {
  $exportComposerMarkdown,
  $importComposerMarkdown,
} from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'

import { PIN_DOCUMENTS } from './corpus'

/** `DEFAULT_PRESERVED_MARKDOWN_CHARS`: what every React host saves with. */
const PRESERVED = ['*', '_', '`', '~']

/** The letter the recorded edit types. */
export const PIN_EDIT_TEXT = 'Z'

const RECORD_PATH = join(process.cwd(), 'web/src/app/editor/pin/lexical-pin.json')

interface PinRecord {
  name: string
  md: string
  saved: string
  resaved?: string
  edited: string
}

function load(source: string): LexicalEditor {
  const editor = createEditor({
    namespace: 'editor-pin',
    nodes: [...COMPOSER_NODES],
    onError: (error) => {
      throw error
    },
  })
  registerRichText(editor)
  editor.update(
    () => {
      $importComposerMarkdown(editor, source)
    },
    { discrete: true },
  )
  return editor
}

function save(editor: LexicalEditor): string {
  let exported = ''
  editor.getEditorState().read(() => {
    exported = $exportComposerMarkdown(editor, PRESERVED)
  })
  return exported
}

/** The first run of text in document order (a tab is not one), or null in a document with none. */
function $firstText(node: LexicalNode): TextNode | null {
  if ($isTextNode(node)) return $isTabNode(node) || node.getTextContent() === '' ? null : node
  if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      const found = $firstText(child)
      if (found) return found
    }
  }
  return null
}

/**
 * The recorded edit: the letter joins the end of the first run of text, in
 * that run's own format, as a letter typed there does. A document with no
 * text gets it in its first block.
 */
function typeAtEndOfFirstText(editor: LexicalEditor): void {
  editor.update(
    () => {
      const first = $firstText($getRoot())
      if (first) {
        first.setTextContent(first.getTextContent() + PIN_EDIT_TEXT)
        return
      }
      $getRoot().selectStart().insertText(PIN_EDIT_TEXT)
    },
    { discrete: true },
  )
}

function record(): PinRecord[] {
  return PIN_DOCUMENTS.map(({ name, md }) => {
    const saved = save(load(md))
    const resaved = save(load(saved))
    const editor = load(md)
    typeAtEndOfFirstText(editor)
    const edited = save(editor)
    return { name, md, saved, ...(resaved === saved ? {} : { resaved }), edited }
  })
}

describe('the editor pin (recorded from the Lexical editor)', () => {
  it('has a unique name for every document', () => {
    const names = PIN_DOCUMENTS.map((d) => d.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('matches the record the Angular editor is held to', () => {
    const fresh = `${JSON.stringify(record(), null, 2)}\n`
    if (process.env.UPDATE_EDITOR_PIN === '1') {
      writeFileSync(RECORD_PATH, fresh)
    }
    expect(readFileSync(RECORD_PATH, 'utf8')).toBe(fresh)
  })
})
