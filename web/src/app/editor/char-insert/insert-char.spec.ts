import { $createNodeSelection, $getRoot, $isElementNode, $isTextNode, $setSelection } from 'lexical'

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'

import { clearBody } from '../../testing/dom'
import { CharRecents } from '../../ui/char-recents'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { CHAR_INSERT_TAG, insertCharAtSelection } from './insert-char'

describe('inserting a character', () => {
  let h: TypeaheadHarness
  let recents: CharRecents

  beforeEach(() => {
    window.localStorage.clear()
    // No typeahead at all: a picker inserts whatever the typed triggers' settings say.
    h = mountTypeaheadEditor(() => [])
    recents = h.injector.get(CharRecents)
  })

  afterEach(() => {
    h.destroy()
    clearBody()
  })

  /** The first block's children. Read context only. */
  const $firstBlockChildren = () => {
    const block = $getRoot().getFirstChild()
    return $isElementNode(block) ? block.getChildren() : []
  }

  it('inserts at the caret with no trailing space and records a recent', async () => {
    h.seed('hello ')
    insertCharAtSelection(h.editor, EMOJI_PROFILE, '😄', recents)
    h.flush()

    expect(h.text()).toBe('hello 😄')
    expect(h.caretOffset()).toBe('hello 😄'.length)
    await h.settle()
    expect(JSON.parse(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey)!)).toEqual(['😄'])
  })

  it('replaces a selection', () => {
    h.seed('hello there')
    h.editor.update(
      () => {
        const text = $firstBlockChildren()[0]
        if ($isTextNode(text)) text.select(6, 11)
      },
      { discrete: true },
    )
    insertCharAtSelection(h.editor, UNICODE_PROFILE, '→', recents)
    h.flush()

    expect(h.text()).toBe('hello →')
  })

  it('keeps the two profiles` recents apart', () => {
    h.seed('start')
    insertCharAtSelection(h.editor, EMOJI_PROFILE, '😄', recents)
    insertCharAtSelection(h.editor, UNICODE_PROFILE, '→', recents)
    h.flush()

    expect(h.text()).toBe('start😄→')
    expect(recents.read(EMOJI_PROFILE)()).toEqual(['😄'])
    expect(recents.read(UNICODE_PROFILE)()).toEqual(['→'])
  })

  it('is one undo step, tagged as a character insert', () => {
    h.seed('ab')
    const tagged: boolean[] = []
    const stop = h.editor.registerUpdateListener(({ tags }) => {
      tagged.push(tags.has(CHAR_INSERT_TAG))
    })
    insertCharAtSelection(h.editor, UNICODE_PROFILE, '→', recents)
    h.flush()
    stop()

    expect(h.text()).toBe('ab→')
    // The insertion's own update carries the tag, and nothing else does.
    expect(tagged.filter(Boolean)).toHaveLength(1)

    h.undo()
    expect(h.text()).toBe('ab')
  })

  it('leaves a selected chip alone, and still remembers the pick', () => {
    h.seedAfterChip(' after')
    h.editor.update(
      () => {
        const selection = $createNodeSelection()
        selection.add($firstBlockChildren()[0].getKey())
        $setSelection(selection)
      },
      { discrete: true },
    )
    const before = JSON.stringify(h.editor.getEditorState().toJSON())
    insertCharAtSelection(h.editor, UNICODE_PROFILE, '→', recents)
    h.flush()

    expect(JSON.stringify(h.editor.getEditorState().toJSON())).toBe(before)
    expect(recents.read(UNICODE_PROFILE)()).toEqual(['→'])
  })
})
