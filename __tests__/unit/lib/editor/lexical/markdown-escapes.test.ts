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

function firstOfType(node: CodecNode, type: string): CodecNode | null {
  if (node.type === type) return node
  for (const child of (node as CodecElement).children ?? []) {
    const found = firstOfType(child, type)
    if (found) return found
  }
  return null
}

describe('escapes in a link’s address and title (#868)', () => {
  it.each([
    ['in both', String.raw`[a](https://example.com/a\_b "it\*s")`],
    ['in the address alone', String.raw`[a](https://example.com/a\_b)`],
    ['in the title alone', String.raw`[a](https://example.com/a_b "it\*s")`],
    ['in an address in angle brackets', String.raw`[a](<https://example.com/a\_b c> "t")`],
    ['beside parentheses and a quote Lexical escapes itself', String.raw`[a](https://example.com/a\(b\)\_c "say \"hi\" \*now\*")`],
    ['an escaped backslash', String.raw`[a](https://example.com/a\\b "c:\\d")`],
    ['beside escapes in the text', String.raw`\_see\_ [a \* b](https://example.com/\~x "T\!") and [c](d\_e)`],
    ['a numeric reference in the title', String.raw`[a](https://example.com/x "&#169; 1924")`],
  ])('keeps them, untouched and after an edit elsewhere: %s', (_name, markdown) => {
    expect(untouched(markdown)).toBe(markdown)
    expect(editedAbove(markdown)).toBe(markdown)
  })

  it('keeps them after an edit of the link’s own text', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`[a](https://example.com/a\_b "it\*s")`)
    firstText(tree.root)!.text = 'the page'
    expect(codec.save(tree)).toBe(String.raw`[the page](https://example.com/a\_b "it\*s")`)
  })

  it('writes an address that was changed as Lexical writes it, and still keeps the title', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load(String.raw`[a](https://example.com/a\_b "it\*s")`)
    ;(firstOfType(tree.root, 'link') as unknown as { url: string }).url = 'https://example.com/new_page'
    expect(codec.save(tree)).toBe(String.raw`[a](https://example.com/new_page "it\*s")`)
  })
})

describe('numeric character references (#868)', () => {
  it.each([
    ['decimal and hexadecimal', 'Copyright &#169; 1924, caf&#xE9; and &#XA9;.'],
    ['beside named ones', 'Fish &amp; chips, &copy; 1924, &#169; and &nbsp;.'],
    ['two in a row', '&#169;&#169; and &#8212;&#8212;'],
    ['one that names a Markdown character', '&#42;not bold&#42; and &#35; and &#38;amp;'],
    ['at a line’s start, where the character would open a block', '&#35; not a heading\n\n&#45; not a list'],
    ['a space', 'two&#32;&#32;spaces and a&#160;hard one'],
    ['leading zeros', '&#0169; and &#x00A9;'],
    ['beside an escape', String.raw`a \* and &#169; and \&#169; together`],
    ['inside bold and hard against italic', '**&#169; 1924** and _italic_&#90;'],
    ['in a code span and a fence, which are text', 'a `&#169;` span\n\n```\n&#169; \\*\n```'],
    ['in a table cell', '| a      | b   |\n| ------ | --- |\n| &#169; | \\*  |'],
  ])('keeps them as written, untouched and after an edit elsewhere: %s', (_name, markdown) => {
    expect(untouched(markdown)).toBe(markdown)
    expect(editedAbove(markdown)).toBe(markdown)
  })

  it('shows and edits the character, not the reference', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load('&#169; 1924')
    expect(firstText(tree.root)!.text).toBe('©')
  })

  it('keeps the reference when text is typed beside it, and drops it with its character', () => {
    const typedBeside = new MarkdownCodec()
    const beside = typedBeside.load('&#169; 1924')
    firstText(beside.root)!.text = '©opyright ©'
    expect(typedBeside.save(beside)).toBe('&#169;opyright © 1924')

    const deleted = new MarkdownCodec()
    const gone = deleted.load('&#169; 1924')
    firstText(gone.root)!.text = 'c.'
    expect(deleted.save(gone)).toBe('c. 1924')
  })

  it('does not let a backslash typed before a reference undo it', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load('a &#169; b')
    firstText(tree.root)!.text = 'a \\'
    expect(codec.save(tree)).toBe('a \\\\&#169; b')
  })

  it('leaves alone a reference no text node holds as a character: a line ending, a tab, and a number that names nothing', () => {
    // Read as Lexical reads them, which is not this module's to change.
    for (const markdown of ['a&#10;b', 'a&#9;b', 'a &#0; b', 'a &#99999999; b']) {
      const codec = new MarkdownCodec()
      expect(JSON.stringify(codec.load(markdown).root)).not.toContain('mdReference')
    }
  })
})

describe('a document with a line that cannot keep its escapes (#868)', () => {
  // Three backslashes at the end of a quote line read differently with the
  // escape remembered. Before, that one line cost the document every escape.
  const QUOTE = '> First line\\\\\\\n> second line'

  it('reads that line plainly and keeps the escapes of every other line', () => {
    const markdown = `Not \\*narration\\*, [a](b\\_c) and &#169;.\n\n${QUOTE}\n\n1\\. not numbered`
    const saved = untouched(markdown)
    expect(saved).toBe('Not \\*narration\\*, [a](b\\_c) and &#169;.\n\n> First line\\\\\n> second line\n\n1\\. not numbered')
    expect(untouched(saved)).toBe(saved)
  })

  it('keeps them with two such lines apart in the document', () => {
    const markdown = `${QUOTE}\n\nNot \\*narration\\*.\n\n${QUOTE}\n\n\\# not a heading`
    expect(untouched(markdown)).toBe(
      '> First line\\\\\n> second line\n\nNot \\*narration\\*.\n\n> First line\\\\\n> second line\n\n\\# not a heading',
    )
  })

  it('keeps an escape outside an unclosed fence', () => {
    expect(untouched('A \\*star\\* here.\n\n```\ncode \\* here')).toBe('A \\*star\\* here.\n\n```\ncode \\* here\n```')
  })
})
