/**
 * `CODE_EDITOR_MAX_CHARS`, `documentEditorKind`, `documentTypeLabel`,
 * `focusLineInText`, `lineOfText` (`lib/ui/document-mode/editor-kind`).
 */

import { CODE_EDITOR_MAX_CHARS, documentEditorKind, documentTypeLabel, focusLineInText, lineOfText } from '@/lib/ui/document-mode/editor-kind'

describe('which editor a file opens in', () => {
  it('sends Markdown to the rich editor, JSON and CSS to the code editor, the rest to the textarea', () => {
    expect(documentEditorKind('notes/Plan.md', 10)).toBe('markdown')
    expect(documentEditorKind('a.MARKDOWN', 10)).toBe('markdown')
    expect(documentEditorKind('Themes/rains/tokens.json', 10)).toBe('json')
    expect(documentEditorKind('Themes/rains/theme.json', 10)).toBe('json')
    expect(documentEditorKind('Themes/rains/styles.css', 10)).toBe('css')
    expect(documentEditorKind('data/log.jsonl', 10)).toBe('plain')
    expect(documentEditorKind('config.yaml', 10)).toBe('plain')
    expect(documentEditorKind('folder.json/README', 10)).toBe('plain')
    expect(documentEditorKind('no-extension', 10)).toBe('plain')
  })

  it('keeps a JSON or CSS file over the size limit in the textarea, still naming it', () => {
    expect(documentEditorKind('big.json', CODE_EDITOR_MAX_CHARS)).toBe('json')
    expect(documentEditorKind('big.json', CODE_EDITOR_MAX_CHARS + 1)).toBe('plain')
    expect(documentTypeLabel('big.json')).toBe('JSON')
    expect(documentTypeLabel('x.css')).toBe('CSS')
    expect(documentTypeLabel('x.md')).toBe('Markdown')
    expect(documentTypeLabel('x.txt')).toBe('Plain text')
  })

  it('finds the line a focus anchor falls on', () => {
    const text = '.a {}\n.qt-card {\n  color: red;\n}\n'
    expect(lineOfText(text, '.qt-card')).toBe(2)
    expect(lineOfText(text, 'COLOR: RED')).toBe(3)
    expect(lineOfText(text, 'absent')).toBeNull()
    expect(lineOfText(text, '  ')).toBeNull()
  })

  it('reveals the text a focus names before its line, and the line only as a fallback (#309)', () => {
    const text = Array.from({ length: 10 }, (_, i) => `.r${i + 1} { color: red; }`).join('\n')
    expect(focusLineInText(text, { highlight: '.r8 ', line: 2 })).toBe(8)
    expect(focusLineInText(text, { anchor: '.r3 ', line: 9 })).toBe(3)
    expect(focusLineInText(text, { highlight: 'absent', line: 2 })).toBe(2)
    expect(focusLineInText(text, { line: 0 })).toBeNull()
    // A highlight is looked for from the anchor down first.
    const repeated = 'a {}\nb { x: 1 }\nc {}\nd { x: 1 }'
    expect(focusLineInText(repeated, { anchor: 'c {}', highlight: 'x: 1' })).toBe(4)
  })
})
