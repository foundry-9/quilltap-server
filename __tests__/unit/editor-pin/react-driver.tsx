/**
 * React's editor, mounted for the editor's pins: the Lexical editor with the
 * plugins Document Mode mounts. What is done to it is
 * `web/src/app/editor/pin/lexical-driver.ts`, which drives the editor
 * `qt-rich-editor` mounts with the same code; here each step runs inside
 * React's `act`. `lexical-actions.test.tsx` records from it and the
 * differential test (`fuzz/`) compares the two mounts step by step.
 *
 * Deleted at cutover (C3) with the recorders.
 */

import React from 'react'
import { act, render } from '@testing-library/react'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { CheckListPlugin } from '@lexical/react/LexicalCheckListPlugin'
import { TablePlugin } from '@lexical/react/LexicalTablePlugin'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
import type { LexicalEditor } from 'lexical'

import { COMPOSER_TRANSFORMERS } from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'
import { FormattingCommandPlugin } from '@/components/chat/lexical/plugins/FormattingCommandPlugin'
import { COMPOSER_NODES } from '@/components/chat/lexical/nodes'

import * as driver from '../../../web/src/app/editor/pin/lexical-driver'
import type { PinAction } from './actions'

export { standInForTheBrowser } from '../../../web/src/app/editor/pin/lexical-driver'

/** React's `act`, as the driver's settling. */
export const settle: driver.Settle = async (work) => {
  await act(work)
}

export const step = (editor: LexicalEditor, work: () => void): Promise<void> => driver.step(editor, work, settle)

export const perform = (editor: LexicalEditor, action: PinAction): Promise<void> => driver.perform(editor, action, settle)

/** A real editor with the plugins Document Mode mounts. */
export function mount(): { editor: LexicalEditor; unmount: () => void } {
  let captured: LexicalEditor | null = null
  function Capture(): null {
    const [editor] = useLexicalComposerContext()
    captured = editor
    return null
  }
  const { unmount } = render(
    <LexicalComposer
      initialConfig={{
        namespace: 'action-pin',
        nodes: COMPOSER_NODES,
        onError: (error: Error) => {
          throw error
        },
      }}
    >
      <RichTextPlugin contentEditable={<ContentEditable />} ErrorBoundary={LexicalErrorBoundary} />
      <ListPlugin />
      <CheckListPlugin />
      <TablePlugin />
      <HistoryPlugin />
      <MarkdownShortcutPlugin transformers={COMPOSER_TRANSFORMERS} />
      <FormattingCommandPlugin />
      <Capture />
    </LexicalComposer>,
  )
  if (!captured) throw new Error('the editor was not captured')
  return { editor: captured, unmount }
}

/** The Markdown React saves for the editor's document. */
export const savedMarkdown = (editor: LexicalEditor): string => driver.savedMarkdown(editor, COMPOSER_TRANSFORMERS)

/** Load `markdown` (with its caret marks) into a mounted editor. */
export const load = (editor: LexicalEditor, markdown: string): Promise<void> =>
  driver.load(editor, markdown, COMPOSER_TRANSFORMERS, settle)
