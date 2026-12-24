/**
 * @jest-environment jsdom
 */

/**
 * What a page does to the editor from outside: focus it, scroll to it, and put
 * text ahead of what is there, against a real editor.
 */

import { focusEditor, prependEditorText, scrollEditorIntoView } from '@/lib/editor/lexical/plugins/external-control'

import { $getRoot, createEditor } from 'lexical'

import { mountPluginEditor, seedParagraph, flush, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

describe('external control', () => {
  let harness: PluginHarness

  beforeEach(() => {
    harness = mountPluginEditor()
  })

  afterEach(() => harness.unmount())

  const paragraphs = () =>
    harness.editor.getEditorState().read(() => $getRoot().getChildren().map((node) => node.getTextContent()))

  it('focuses the editing surface with the options given', () => {
    const focus = jest.spyOn(harness.editor.getRootElement()!, 'focus')
    focusEditor(harness.editor, { preventScroll: true })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('scrolls the editing surface into view with the options given', () => {
    const scroll = jest.fn()
    harness.editor.getRootElement()!.scrollIntoView = scroll
    scrollEditorIntoView(harness.editor, { block: 'nearest' })
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('does nothing when the editor has no surface', () => {
    const bare = createEditor({ namespace: 'bare', onError: (error) => { throw error } })
    expect(() => focusEditor(bare)).not.toThrow()
    expect(() => scrollEditorIntoView(bare)).not.toThrow()
  })

  it('puts the text and a blank line above what is there, and takes the focus', () => {
    seedParagraph(harness.editor, 'the old words')
    const focus = jest.spyOn(harness.editor.getRootElement()!, 'focus')
    prependEditorText(harness.editor, 'the new words')
    flush(harness.editor)
    expect(paragraphs()).toEqual(['the new words', '', 'the old words'])
    expect(focus).toHaveBeenCalled()
  })

  it('fills an empty editor with the text and a blank line', () => {
    const focus = jest.spyOn(harness.editor.getRootElement()!, 'focus')
    prependEditorText(harness.editor, 'first words')
    flush(harness.editor)
    expect(focus).toHaveBeenCalled()
    expect(paragraphs()).toEqual(['first words', ''])
  })
})
