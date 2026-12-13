/**
 * The chord grammar (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.4): Primary on and off a Mac, exact modifiers, `code` matching under a
 * Mac's Option layer (#519), quoted characters on `key`, `Digit1-9`, and an
 * input-method composition never matching.
 */

import { formatChord, matchChord, parseChord, resolveChord, type ChordEvent } from '@/lib/keyboard/chords'

function ev(init: Partial<ChordEvent>): ChordEvent {
  return { key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init }
}

describe('parseChord', () => {
  it('reads modifiers and each kind of key', () => {
    expect(parseChord('Primary+Alt+KeyW')).toMatchObject({ primary: true, alt: true, ctrl: false, shift: false, key: { kind: 'code', value: 'KeyW' } })
    expect(parseChord('Ctrl+Backquote').key).toEqual({ kind: 'code', value: 'Backquote' })
    expect(parseChord('Shift+Enter').key).toEqual({ kind: 'named', value: 'Enter' })
    expect(parseChord("'?'").key).toEqual({ kind: 'char', value: '?' })
    expect(parseChord('Primary+Alt+Digit1-9').key).toEqual({ kind: 'digit-range' })
  })

  it('refuses what the grammar does not know', () => {
    expect(() => parseChord('Hyper+KeyW')).toThrow(/modifier/)
    expect(() => parseChord('Primary+w')).toThrow(/key/)
    expect(() => parseChord("Shift+'?'")).toThrow(/quoted/)
    expect(() => parseChord('Alt+Alt+KeyW')).toThrow(/repeated/)
  })
})

describe('matchChord', () => {
  describe('Primary', () => {
    it('is Cmd on a Mac, with Ctrl up', () => {
      expect(matchChord(ev({ code: 'KeyK', key: 'k', metaKey: true }), 'Primary+KeyK', true)).toBe(true)
      expect(matchChord(ev({ code: 'KeyK', key: 'k', ctrlKey: true }), 'Primary+KeyK', true)).toBe(false)
      expect(matchChord(ev({ code: 'KeyK', key: 'k', metaKey: true, ctrlKey: true }), 'Primary+KeyK', true)).toBe(false)
    })

    it('is Ctrl elsewhere, with Meta up', () => {
      expect(matchChord(ev({ code: 'KeyK', key: 'k', ctrlKey: true }), 'Primary+KeyK', false)).toBe(true)
      expect(matchChord(ev({ code: 'KeyK', key: 'k', metaKey: true }), 'Primary+KeyK', false)).toBe(false)
    })

    it('leaves Ctrl as the Control key on a Mac', () => {
      expect(matchChord(ev({ code: 'Backquote', key: '`', ctrlKey: true }), 'Ctrl+Backquote', true)).toBe(true)
      expect(matchChord(ev({ code: 'Backquote', key: '`', metaKey: true }), 'Ctrl+Backquote', true)).toBe(false)
      expect(matchChord(ev({ code: 'Backquote', key: '`', ctrlKey: true }), 'Ctrl+Backquote', false)).toBe(true)
    })
  })

  it('needs the modifiers exactly', () => {
    const chord = 'Primary+Alt+KeyW'
    expect(matchChord(ev({ code: 'KeyW', ctrlKey: true, altKey: true }), chord, false)).toBe(true)
    expect(matchChord(ev({ code: 'KeyW', ctrlKey: true, altKey: true, shiftKey: true }), chord, false)).toBe(false)
    expect(matchChord(ev({ code: 'KeyW', ctrlKey: true }), chord, false)).toBe(false)
    expect(matchChord(ev({ key: 'Enter', shiftKey: true }), 'Enter', false)).toBe(false)
    expect(matchChord(ev({ key: 'Enter', altKey: true }), 'Enter', false)).toBe(false)
    expect(matchChord(ev({ key: 'Enter' }), 'Enter', false)).toBe(true)
  })

  it('matches a code key on `code`, whatever character a Mac\'s Option layer types (#519)', () => {
    expect(matchChord(ev({ key: '∑', code: 'KeyW', metaKey: true, altKey: true }), 'Primary+Alt+KeyW', true)).toBe(true)
    expect(matchChord(ev({ key: '«', code: 'Backslash', metaKey: true, altKey: true }), 'Primary+Alt+Backslash', true)).toBe(true)
    expect(matchChord(ev({ key: '‘', code: 'BracketRight', metaKey: true, altKey: true }), 'Primary+Alt+BracketRight', true)).toBe(true)
    // The character alone is not enough.
    expect(matchChord(ev({ key: 'w', code: 'KeyZ', metaKey: true, altKey: true }), 'Primary+Alt+KeyW', true)).toBe(false)
  })

  it('matches a quoted character on `key`, with Shift allowed and nothing else', () => {
    expect(matchChord(ev({ key: '?', code: 'Slash', shiftKey: true }), "'?'", false)).toBe(true)
    expect(matchChord(ev({ key: '?', code: 'Minus' }), "'?'", false)).toBe(true)
    expect(matchChord(ev({ key: '/', code: 'Slash' }), "'/'", false)).toBe(true)
    expect(matchChord(ev({ key: '?', code: 'Slash', shiftKey: true, metaKey: true }), "'?'", true)).toBe(false)
    expect(matchChord(ev({ key: '/', code: 'Slash', ctrlKey: true }), "'/'", false)).toBe(false)
    expect(matchChord(ev({ key: '/', code: 'Slash', altKey: true }), "'/'", false)).toBe(false)
  })

  it('passes the digit of a Digit1-9 chord', () => {
    expect(matchChord(ev({ code: 'Digit3', key: '3', ctrlKey: true, altKey: true }), 'Primary+Alt+Digit1-9', false)).toEqual({ digit: 3 })
    expect(matchChord(ev({ code: 'Digit1', key: '¡', metaKey: true, altKey: true }), 'Primary+Alt+Digit1-9', true)).toEqual({ digit: 1 })
    expect(matchChord(ev({ code: 'Digit0', key: '0', ctrlKey: true, altKey: true }), 'Primary+Alt+Digit1-9', false)).toBe(false)
  })

  it('never matches while an input method is composing', () => {
    expect(matchChord(ev({ key: 'Enter', isComposing: true }), 'Enter', false)).toBe(false)
    expect(matchChord(ev({ key: '?', isComposing: true }), "'?'", false)).toBe(false)
  })
})

describe('resolveChord', () => {
  it('names the physical keys per platform', () => {
    expect(resolveChord('Primary+Alt+ArrowRight', true)).toEqual({ ctrl: false, meta: true, alt: true, shift: false, key: 'key:ArrowRight' })
    expect(resolveChord('Primary+Alt+ArrowRight', false)).toEqual({ ctrl: true, meta: false, alt: true, shift: false, key: 'key:ArrowRight' })
    expect(resolveChord("'?'", true)).toEqual({ ctrl: false, meta: false, alt: false, shift: null, key: 'char:?' })
  })
})

describe('formatChord', () => {
  it('writes a chord in each platform\'s words', () => {
    expect(formatChord('Primary+Alt+KeyW', true)).toBe('Cmd+Option+W')
    expect(formatChord('Primary+Alt+KeyW', false)).toBe('Ctrl+Alt+W')
    expect(formatChord('Ctrl+Backquote', true)).toBe('Control+`')
    expect(formatChord('Ctrl+Backquote', false)).toBe('Ctrl+`')
    expect(formatChord('Primary+Shift+Enter', true)).toBe('Cmd+Shift+Enter')
    expect(formatChord('Primary+Alt+Digit1-9', false)).toBe('Ctrl+Alt+1-9')
    expect(formatChord('Primary+Alt+BracketRight', true)).toBe('Cmd+Option+]')
    expect(formatChord('Primary+Alt+Backslash', false)).toBe('Ctrl+Alt+\\')
    expect(formatChord('Primary+Alt+ArrowLeft', false)).toBe('Ctrl+Alt+Left Arrow')
    expect(formatChord("'?'", true)).toBe('?')
  })

  it("names a Mac's delete keys as they are labelled", () => {
    expect(formatChord('Backspace', true)).toBe('Delete')
    expect(formatChord('Delete', true)).toBe('Forward Delete')
    expect(formatChord('Backspace', false)).toBe('Backspace')
  })
})
