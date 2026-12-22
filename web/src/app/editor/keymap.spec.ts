import { escapeCodeBlock } from './keymap'
import { press, run, shown, type, viewOf } from './spec-harness'

function after(markdown: string, key: string, init: KeyboardEventInit = {}): string {
  const view = viewOf(markdown)
  press(view, key, init)
  const out = shown(view.state)
  view.destroy()
  return out
}

describe('editor keys', () => {
  describe('Enter', () => {
    it('splits a paragraph', () => {
      expect(after('one‸two', 'Enter')).toBe('one\n‸two')
    })

    it('goes on from the end of a heading in a paragraph', () => {
      const view = viewOf('# Title‸')
      press(view, 'Enter')
      type(view, 'x')
      expect(shown(view.state)).toBe('# Title\nx‸')
    })

    it('keeps the rest of a heading a heading', () => {
      expect(after('# Ti‸tle', 'Enter')).toBe('# Ti\n# ‸tle')
    })

    it('opens a paragraph above a heading from its start', () => {
      expect(after('# ‸Title', 'Enter')).toBe('\n# ‸Title')
    })

    it('goes on from a quote in a paragraph', () => {
      expect(after('> one‸two', 'Enter')).toBe('> one\n‸two')
    })

    it('adds an item to a list, unchecked in a check list', () => {
      expect(after('- one‸', 'Enter')).toBe('- one\n- ‸')
      expect(after('- [x] one‸', 'Enter')).toBe('- [x] one\n- [ ] ‸')
    })

    it('ends an outermost list from an empty item', () => {
      const view = viewOf('- one‸')
      press(view, 'Enter')
      press(view, 'Enter')
      type(view, 'x')
      expect(shown(view.state)).toBe('- one\nx‸')
    })

    it('leaves a nested list from an empty item', () => {
      const view = viewOf('- one\n    - two‸')
      press(view, 'Enter')
      press(view, 'Enter')
      type(view, 'x')
      expect(shown(view.state)).toBe('- one\n    - two\n- x‸')
    })

    it('adds a line to a code block, with the tabs of the line before', () => {
      expect(after('```\n\tone‸\n```', 'Enter')).toBe('```\n\tone\n\t‸\n```')
    })

    it('leaves a code block that ends in two empty lines', () => {
      const view = viewOf('```\none‸\n```')
      press(view, 'Enter')
      press(view, 'Enter')
      press(view, 'Enter')
      type(view, 'x')
      expect(shown(view.state)).toBe('```\none\n```\nx‸')
    })
  })

  describe('the composer\'s code block escape', () => {
    it('leaves the block from a blank last line, removing that line only', () => {
      expect(run('```\none\n‸\n```', escapeCodeBlock)).toBe('```\none\n```\n‸')
      expect(run('```\none\n\n  ‸\n```', escapeCodeBlock)).toBe('```\none\n\n```\n‸')
    })

    it('does not fire on a line with text, or on a one-line block', () => {
      expect(run('```\none\ntwo‸\n```', escapeCodeBlock)).toBeNull()
      expect(run('```\n‸\n```', escapeCodeBlock)).toBeNull()
    })
  })

  it('Shift+Enter breaks the line inside the block', () => {
    expect(after('> one‸two', 'Enter', { shiftKey: true })).toBe('> one\n> ‸two')
    expect(after('```\none‸\n```', 'Enter', { shiftKey: true })).toBe('```\none\n‸\n```')
  })

  describe('Backspace at the start of a block', () => {
    it('first in the document, makes a quote and a code block a paragraph and leaves a heading a heading', () => {
      expect(after('> ‸said', 'Backspace')).toBe('‸said')
      expect(after('```\n‸code\n```', 'Backspace')).toBe('‸code')
      expect(after('# ‸Title', 'Backspace')).toBe('# ‸Title')
    })

    it('joins the block to the end of the block before it, which keeps its type', () => {
      expect(after('one\n# ‸Title', 'Backspace')).toBe('one‸Title')
      expect(after('# one\n> ‸said', 'Backspace')).toBe('# one‸said')
      expect(after('- one\n    - two\n## ‸Title', 'Backspace')).toBe('- one\n    - two‸Title')
      expect(after('```\none\n```\n‸two', 'Backspace')).toBe('```\none‸two\n```')
    })

    it('after a blank line, takes the blank line and leaves the block what it is', () => {
      expect(after('one\n\n# ‸Title', 'Backspace')).toBe('one\n# ‸Title')
    })

    it('does nothing after a table', () => {
      const table = '| a   | b   |\n| --- | --- |\n| c   | d   |'
      expect(after(`${table}\n‸text`, 'Backspace')).toBe(`${table}\n‸text`)
    })

    it('lifts a nested item, and takes an outermost item out of its list', () => {
      expect(after('- one\n    - ‸two', 'Backspace')).toBe('- one\n- ‸two')
      expect(after('- one\n- ‸two\n- three', 'Backspace')).toBe('- one\n‸two\n- three')
    })
  })

  describe('Tab', () => {
    it('nests and lifts in a list', () => {
      expect(after('- one\n- tw‸o', 'Tab')).toBe('- one\n  - tw‸o')
      expect(after('- one\n    - tw‸o', 'Tab', { shiftKey: true })).toBe('- one\n- tw‸o')
    })

    it('is left to the browser outside a list', () => {
      const view = viewOf('pla‸in')
      expect(press(view, 'Tab')).toBe(false)
      view.destroy()
    })
  })

  it('answers the bold and italic chords', () => {
    expect(after('a ‸word‸ b', 'b', { ctrlKey: true })).toBe('a ‸**word‸** b')
    expect(after('a ‸word‸ b', 'i', { ctrlKey: true })).toBe('a ‸_word‸_ b')
  })
})
