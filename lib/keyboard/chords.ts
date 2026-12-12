/**
 * Keyboard chords: parse, match and format.
 *
 * A chord is a string of `+`-joined tokens: modifiers, then one key.
 *
 *  - Modifiers: `Primary` (Cmd on a Mac, Ctrl elsewhere, with the other one
 *    up), `Ctrl` (the Control key on every platform), `Alt` (Option on a Mac)
 *    and `Shift`. They must match exactly: an extra modifier held down is a
 *    different chord.
 *  - A `KeyboardEvent.code` name (`KeyW`, `Digit1`, `Backslash`, `BracketLeft`,
 *    `Backquote`), matched on `e.code`, so a Mac's Option layer (Option+W types
 *    `∑`) and the keyboard layout do not matter. `Digit1-9` is a range and the
 *    match carries the digit.
 *  - A named key (`Enter`, `Escape`, `ArrowLeft`, `Home`, `End`, `Delete`,
 *    `Backspace`, …), matched on `e.key`.
 *  - A quoted character (`'?'`, `'/'`), matched on `e.key` with only Shift
 *    allowed, so it follows the printed key on any layout.
 *
 * An event that is part of an input-method composition never matches.
 *
 * This module is pure apart from its default platform, which is read from
 * `isMacKeyboard()` when the caller does not pass one.
 *
 * @module lib/keyboard/chords
 */

import { isMacKeyboard } from './platform'

/** The fields of a keyboard event a chord is matched against. */
export type ChordEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & {
  isComposing?: boolean
}

/** What a match returns: `true`, or the digit for a `Digit1-9` chord. */
export type ChordMatch = boolean | { digit: number }

type ChordKey =
  | { kind: 'code'; value: string }
  | { kind: 'digit-range' }
  | { kind: 'named'; value: string }
  | { kind: 'char'; value: string }

export interface ParsedChord {
  primary: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  key: ChordKey
}

/** The physical modifier keys a chord needs on one platform, and its key. */
export interface ResolvedChord {
  ctrl: boolean
  meta: boolean
  alt: boolean
  /** null for a quoted character, which allows Shift either way. */
  shift: boolean | null
  /** `code:KeyW`, `key:Enter`, `char:?` or `digits` — comparable across chords. */
  key: string
}

const CODE_KEY = /^(?:Key[A-Z]|Digit[0-9]|Backslash|BracketLeft|BracketRight|Backquote|Slash|Comma|Period|Semicolon|Quote|Minus|Equal)$/

const NAMED_KEYS = new Set([
  'Enter',
  'Escape',
  'Tab',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Delete',
  'Backspace',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
])

const MODIFIERS = new Set(['Primary', 'Ctrl', 'Alt', 'Shift'])

/** Parses a chord string; throws on a token the grammar does not know. */
export function parseChord(chord: string): ParsedChord {
  const tokens = chord.split('+')
  const keyToken = tokens.pop()
  if (!keyToken) throw new Error(`Empty chord: "${chord}"`)

  const result: ParsedChord = { primary: false, ctrl: false, alt: false, shift: false, key: { kind: 'named', value: '' } }
  for (const token of tokens) {
    if (!MODIFIERS.has(token)) throw new Error(`Unknown modifier "${token}" in chord "${chord}"`)
    const field = token === 'Primary' ? 'primary' : token === 'Ctrl' ? 'ctrl' : token === 'Alt' ? 'alt' : 'shift'
    if (result[field]) throw new Error(`Modifier "${token}" repeated in chord "${chord}"`)
    result[field] = true
  }

  const quoted = /^'(.)'$/u.exec(keyToken)
  if (quoted) {
    if (tokens.length > 0) throw new Error(`A quoted character takes no modifiers: "${chord}"`)
    result.key = { kind: 'char', value: quoted[1] }
  } else if (keyToken === 'Digit1-9') {
    result.key = { kind: 'digit-range' }
  } else if (CODE_KEY.test(keyToken)) {
    result.key = { kind: 'code', value: keyToken }
  } else if (NAMED_KEYS.has(keyToken)) {
    result.key = { kind: 'named', value: keyToken }
  } else {
    throw new Error(`Unknown key "${keyToken}" in chord "${chord}"`)
  }

  return result
}

/** The physical keys a chord needs on one platform. */
export function resolveChord(chord: string, mac: boolean): ResolvedChord {
  const p = parseChord(chord)
  const key =
    p.key.kind === 'digit-range' ? 'digits'
      : p.key.kind === 'code' ? `code:${p.key.value}`
        : p.key.kind === 'named' ? `key:${p.key.value}`
          : `char:${p.key.value}`
  if (p.key.kind === 'char') return { ctrl: false, meta: false, alt: false, shift: null, key }
  return {
    ctrl: p.ctrl || (p.primary && !mac),
    meta: p.primary && mac,
    alt: p.alt,
    shift: p.shift,
    key,
  }
}

/**
 * Whether a keyboard event is this chord. Returns `{ digit }` for a matching
 * `Digit1-9` chord, `true` for any other match, `false` otherwise.
 */
export function matchChord(e: ChordEvent, chord: string, mac: boolean = isMacKeyboard()): ChordMatch {
  if (e.isComposing) return false
  const p = parseChord(chord)
  const want = resolveChord(chord, mac)

  if (e.ctrlKey !== want.ctrl || e.metaKey !== want.meta || e.altKey !== want.alt) return false
  if (want.shift !== null && e.shiftKey !== want.shift) return false

  switch (p.key.kind) {
    case 'char':
      return e.key === p.key.value
    case 'named':
      return e.key === p.key.value
    case 'code':
      return e.code === p.key.value
    case 'digit-range': {
      const digit = /^Digit([1-9])$/.exec(e.code ?? '')
      return digit ? { digit: Number(digit[1]) } : false
    }
  }
}

const CODE_LABELS: Record<string, string> = {
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Slash: '/',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Minus: '-',
  Equal: '=',
}

const NAMED_LABELS: Record<string, string> = {
  ArrowLeft: 'Left Arrow',
  ArrowRight: 'Right Arrow',
  ArrowUp: 'Up Arrow',
  ArrowDown: 'Down Arrow',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
}

/** The words for a chord's key on one platform. */
function keyLabel(key: ChordKey, mac: boolean): string {
  switch (key.kind) {
    case 'char':
      return key.value
    case 'digit-range':
      return '1-9'
    case 'code': {
      const letter = /^Key([A-Z])$/.exec(key.value)
      if (letter) return letter[1]
      const digit = /^Digit([0-9])$/.exec(key.value)
      if (digit) return digit[1]
      return CODE_LABELS[key.value] ?? key.value
    }
    case 'named':
      // A Mac's delete key sends Backspace; the key that sends Delete is
      // forward delete (Fn+Delete on a laptop).
      if (mac && key.value === 'Backspace') return 'Delete'
      if (mac && key.value === 'Delete') return 'Forward Delete'
      return NAMED_LABELS[key.value] ?? key.value
  }
}

/** A chord in the words of one platform: `Cmd+Option+W` on a Mac, `Ctrl+Alt+W` elsewhere. */
export function formatChord(chord: string, mac: boolean): string {
  const p = parseChord(chord)
  const parts: string[] = []
  if (p.ctrl) parts.push(mac ? 'Control' : 'Ctrl')
  if (p.primary) parts.push(mac ? 'Cmd' : 'Ctrl')
  if (p.alt) parts.push(mac ? 'Option' : 'Alt')
  if (p.shift) parts.push('Shift')
  parts.push(keyLabel(p.key, mac))
  return parts.join('+')
}
