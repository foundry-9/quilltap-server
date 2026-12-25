/**
 * How a text file is previewed: Markdown, highlighted code (and in which
 * language), or plain text.
 */

import { getLanguageFromMimeType, isMarkdownFile, shouldUseSyntaxHighlighting } from '@/lib/library/text-preview'
import type { FileInfo } from '@/lib/library/preview-file'

const file = (originalFilename: string, mimeType: string) => ({ originalFilename, mimeType }) as FileInfo

describe('isMarkdownFile', () => {
  it('knows Markdown by type or extension', () => {
    expect(isMarkdownFile(file('notes', 'text/markdown'))).toBe(true)
    expect(isMarkdownFile(file('NOTES.MD', 'text/plain'))).toBe(true)
    expect(isMarkdownFile(file('a.markdown', 'application/octet-stream'))).toBe(true)
    expect(isMarkdownFile(file('a.md.txt', 'text/plain'))).toBe(false)
  })
})

describe('getLanguageFromMimeType', () => {
  it.each([
    ['application/json', 'json'],
    ['application/xml', 'xml'],
    ['application/javascript', 'javascript'],
    ['application/typescript', 'typescript'],
    ['text/javascript', 'javascript'],
    ['text/typescript', 'typescript'],
    ['text/html', 'html'],
    ['text/css', 'css'],
    ['text/markdown', 'markdown'],
    ['text/yaml', 'yaml'],
    ['text/csv', 'csv'],
    ['text/x-python', 'python'],
    ['text/x-ruby', 'ruby'],
    ['text/x-rust', 'rust'],
    ['text/x-go', 'go'],
    ['text/x-java', 'java'],
    ['text/x-kotlin', 'kotlin'],
    ['text/x-scala', 'scala'],
    ['text/x-swift', 'swift'],
    ['text/x-c', 'c'],
    ['text/x-c++', 'cpp'],
    ['text/x-csharp', 'csharp'],
    ['text/x-php', 'php'],
    ['text/x-perl', 'perl'],
    ['text/x-r', 'r'],
    ['text/x-lua', 'lua'],
    ['text/x-dart', 'dart'],
    ['text/x-elixir', 'elixir'],
    ['text/x-erlang', 'erlang'],
    ['text/x-clojure', 'clojure'],
    ['text/x-haskell', 'haskell'],
    ['text/x-ocaml', 'ocaml'],
    ['text/x-fsharp', 'fsharp'],
    ['text/x-shellscript', 'bash'],
    ['text/x-powershell', 'powershell'],
    ['text/x-batch', 'batch'],
    ['text/x-sql', 'sql'],
    ['text/toml', 'toml'],
    ['text/x-vue', 'markup'],
    ['text/x-svelte', 'markup'],
    ['text/x-scss', 'scss'],
    ['text/x-sass', 'sass'],
    ['text/x-less', 'less'],
    ['text/x-graphql', 'graphql'],
    ['text/x-dockerfile', 'docker'],
    ['text/x-makefile', 'makefile'],
  ])('reads %s as %s', (mime, language) => {
    expect(getLanguageFromMimeType(mime)).toBe(language)
  })

  it.each([
    ['application/ld+json', 'json'],
    ['application/x-javascript', 'javascript'],
    ['application/x-typescript', 'typescript'],
    ['application/xhtml+x', 'html'],
    ['application/x-css', 'css'],
    ['image/svg+xml', 'xml'],
    ['text/x-markdown', 'markdown'],
    ['application/x-yaml', 'yaml'],
    ['application/x-python-code', 'python'],
    ['application/x-ruby', 'ruby'],
    ['application/rust', 'rust'],
    ['application/java-vm', 'java'],
    ['application/x-shellscript', 'bash'],
    ['application/octet-stream', 'text'],
  ])('guesses %s as %s', (mime, language) => {
    expect(getLanguageFromMimeType(mime)).toBe(language)
  })
})

describe('shouldUseSyntaxHighlighting', () => {
  it.each([
    'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'sql', 'graphql', 'gql',
  ])('highlights a plain-text .%s file', (extension) => {
    expect(shouldUseSyntaxHighlighting('text/plain', `Thing.${extension.toUpperCase()}`)).toBe(true)
  })

  it('leaves other plain text plain', () => {
    expect(shouldUseSyntaxHighlighting('text/plain', 'diary.txt')).toBe(false)
    expect(shouldUseSyntaxHighlighting('text/plain', 'data.json.txt')).toBe(false)
  })

  it('highlights code types, not Markdown or unknown ones', () => {
    expect(shouldUseSyntaxHighlighting('text/x-python', 'a.py')).toBe(true)
    expect(shouldUseSyntaxHighlighting('text/markdown', 'a.md')).toBe(false)
    expect(shouldUseSyntaxHighlighting('application/octet-stream', 'a.sh')).toBe(false)
  })
})
