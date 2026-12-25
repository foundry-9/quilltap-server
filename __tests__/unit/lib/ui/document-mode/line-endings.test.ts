import { keepLineEndings } from '@/lib/ui/document-mode/line-endings'

describe('keepLineEndings', () => {
  const CRLF = 'one\r\ntwo\r\nthree\r\n'

  it.each([
    ['nothing changed', CRLF, 'one\ntwo\nthree\n', CRLF],
    ['a letter typed', CRLF, 'one\ntwoo\nthree\n', 'one\r\ntwoo\r\nthree\r\n'],
    ['a line added', CRLF, 'one\n\ntwo\nthree\n', 'one\r\n\r\ntwo\r\nthree\r\n'],
    ['a line added at the end', CRLF, 'one\ntwo\nthree\nfour\n', 'one\r\ntwo\r\nthree\r\nfour\r\n'],
    ['a line taken out', CRLF, 'one\nthree\n', 'one\r\nthree\r\n'],
    ['two lines joined', CRLF, 'onetwo\nthree\n', 'onetwo\r\nthree\r\n'],
    ['everything replaced', CRLF, 'a\nb', 'a\r\nb'],
    ['everything deleted', CRLF, '', ''],
    ['an LF file', 'one\ntwo\n', 'one\ntwo!\n', 'one\ntwo!\n'],
    ['a file of both endings', 'a\r\nb\nc\nd\n', 'a\nb\nc!\n\nd\n', 'a\r\nb\nc!\n\nd\n'],
    ['a file typed into from empty', '', 'a\nb', 'a\nb'],
  ])('%s', (_name, file, held, expected) => {
    expect(keepLineEndings(file, held)).toBe(expected)
  })
})
