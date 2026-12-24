/**
 * Line endings through a text area.
 *
 * A text area holds only LF: it gives back a CRLF file with every ending
 * changed, so one letter typed in the source view would rewrite every line.
 *
 * @module lib/ui/document-mode/line-endings
 */

/** `text` as a text area holds it. */
function asHeld(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * What the person typed, in the file's own line endings. `held` is the text
 * area's whole text after an edit of `file`: the lines before and after the
 * change keep the endings they have in the file, and what is new takes the one
 * the file uses most.
 */
export function keepLineEndings(file: string, held: string): string {
  if (!file.includes('\r')) return held

  const before = asHeld(file)
  const shorter = Math.min(before.length, held.length)
  let start = 0
  while (start < shorter && before[start] === held[start]) start++
  let end = 0
  while (end < shorter - start && before[before.length - 1 - end] === held[held.length - 1 - end]) end++

  const crlf = file.split('\r\n').length - 1
  const lone = before.split('\n').length - 1 - crlf
  const typed = held.slice(start, held.length - end)
  return (
    file.slice(0, offsetInFile(file, start)) +
    (crlf >= lone ? typed.replaceAll('\n', '\r\n') : typed) +
    file.slice(offsetInFile(file, before.length - end))
  )
}

/** Where the character at `index` of the held text stands in `file`; a CRLF is one character there. */
function offsetInFile(file: string, index: number): number {
  let offset = 0
  for (let i = 0; i < index; i++) offset += file[offset] === '\r' && file[offset + 1] === '\n' ? 2 : 1
  return offset
}
