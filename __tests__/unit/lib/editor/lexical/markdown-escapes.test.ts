import type { CodecElement, CodecNode } from '@/lib/editor/markdown-codec'
import { MarkdownCodec } from '@/lib/editor/markdown-codec'

function firstText(node: CodecNode): CodecNode | null {
  if (node.type === 'text') return node
  for (const child of (node as CodecElement).children ?? []) {
    const found = firstText(child)
    if (found) return found
  }
  return null
}

const untouched = (markdown: string): string => {
  const codec = new MarkdownCodec()
  return codec.save(codec.load(markdown))
}

/** Saved after a letter is typed into the document's first line. */
const editedAbove = (markdown: string): string => {
  const codec = new MarkdownCodec()
  const tree = codec.load(`Lamplight\n\n${markdown}`)
  firstText(tree.root)!.text = 'Lamplights'
  return codec.save(tree).replace(/^Lamplights\n\n/, '')
}

describe('backslash escapes through the rich editor', () => {
  const kept: Array<[string, string]> = [
    ['stars', String.raw`Not \*narration\* here.`],
    ['underscores', String.raw`A \_literal\_ pair, and snake\_case.`],
    ['backtick and tilde', 'A \\` and a \\~ kept.'],
    ['brackets', String.raw`A \[bracket\] and a \(paren\).`],
    ['a pipe in prose', String.raw`a\|b`],
    ['a numbered line that is not a list', String.raw`1\. not numbered`],
    ['a bullet that is not a list', String.raw`\- not a list`],
    ['a hash that is not a heading', String.raw`\# not a heading`],
    ['a quote mark that is not a quote', String.raw`\> not a quote`],
    ['two in a row', String.raw`\*\*not bold\*\* and \\\* both`],
    ['an escaped backslash', String.raw`C:\\Drafts`],
    ['inside bold', String.raw`**a \* b**`],
    ['at the edges of bold', String.raw`so **\[x\]** it is`],
    ['in a heading', String.raw`## Chapter 1\. The \*Lamp\*`],
    ['in a list item', String.raw`- one \* two
- 3\. three`],
    ['in a link text', String.raw`[a \[b\] c](https://example.com/x)`],
    ['in an address in the text', String.raw`see https://example.com/a\_b for more`],
    ['around a code span', 'an \\_escape\\_, `code\\*` and \\*another\\*'],
    ['a code span that ends in a backslash', '`C:\\` and \\*this\\*'],
    ['in a fence', '```\n\\*literal\\* and \\| and 1\\.\n```'],
    ['no escape at all', String.raw`*narration* and _italic_ and C:\Users\a \ b`],
  ]

  it.each(kept)('keeps the document as written: %s', (_name, markdown) => {
    expect(untouched(markdown)).toBe(markdown)
  })

  it.each(kept)('keeps them after an edit elsewhere: %s', (_name, markdown) => {
    expect(editedAbove(markdown)).toBe(markdown)
  })

  it('keeps an escape after an edit in its own line', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`Lamp \*light\*`)
    firstText(tree.root)!.text = 'The lamp '
    expect(codec.save(tree)).toBe(String.raw`The lamp \*light\*`)
  })

  it('escapes only the first of the character when more is typed beside it', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`\*`)
    firstText(tree.root)!.text = '* and *smiles*'
    expect(codec.save(tree)).toBe(String.raw`\* and *smiles*`)
  })

  it('leaves no escape when the character is deleted', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`\*`)
    firstText(tree.root)!.text = 'star'
    expect(codec.save(tree)).toBe('star')
  })

  it('does not let a backslash typed before an escape undo it', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`a \* b`)
    firstText(tree.root)!.text = 'a \\'
    expect(codec.save(tree)).toBe(String.raw`a \\\* b`)
  })

  it('does not escape a character the person typed', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`x \* y`)
    firstText(tree.root)!.text = '*smiles* '
    expect(codec.save(tree)).toBe(String.raw`*smiles* \* y`)
  })
})

describe('escapes in a table', () => {
  it.each([
    ['a pipe', String.raw`| Expr | Means  |
| ---- | ------ |
| a\|b | either |`],
    ['stars and underscores', String.raw`| Expr  | Means |
| ----- | ----- |
| \*a\* | s\_c  |`],
    ['brackets and an escaped backslash', String.raw`| Expr  | Means |
| ----- | ----- |
| \[a\] | c:\\d |`],
  ])('keeps %s, untouched and after an edit elsewhere', (_name, table) => {
    expect(untouched(table)).toBe(table)
    expect(editedAbove(table)).toBe(table)
  })

  it('keeps an escaped pipe that ends a row with no closing pipe', () => {
    expect(untouched('| a | b |\n| --- | --- |\n| 1 | 2\\|')).toBe('| a   | b   |\n| --- | --- |\n| 1   | 2\\| |')
  })
})
