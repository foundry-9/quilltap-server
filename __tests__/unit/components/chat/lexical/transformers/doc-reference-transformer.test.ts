/**
 * `#[path](qtap://Store/path)` ⇄ `DocumentReferenceNode`.
 *
 * The byte-for-byte round trips live in the idempotency table
 * (`markdown-roundtrip-idempotency.test.ts`). This suite is about the node the
 * import makes — that a reference becomes ONE chip carrying the address and the
 * name, that an ordinary link stays a link, and that near-misses stay text —
 * and about the rich → source → rich trip the composer's mode toggle makes.
 */

import { createEditor, $getRoot, $isElementNode, $isTextNode, type LexicalEditor, type LexicalNode } from 'lexical'
import { registerRichText } from '@lexical/rich-text'
import { $isLinkNode } from '@lexical/link'

import { COMPOSER_NODES } from '@/components/chat/lexical/nodes'
import {
  COMPOSER_TRANSFORMERS,
  $exportComposerMarkdown,
  $importComposerMarkdown,
} from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'
import { DOC_REFERENCE_TRANSFORMER } from '@/components/chat/lexical/transformers/doc-reference-transformer'
import {
  $createDocumentReferenceNode,
  $isDocumentReferenceNode,
  DocumentReferenceNode,
} from '@/components/chat/lexical/nodes/DocumentReferenceNode'
import { LINK } from '@lexical/markdown'

const PRESERVED = ['*', '_', '`', '~']

function makeEditor(): LexicalEditor {
  const editor = createEditor({
    namespace: 'doc-reference-transformer',
    nodes: [...COMPOSER_NODES],
    onError: (error) => {
      throw error
    },
  })
  registerRichText(editor)
  return editor
}

function importMarkdown(editor: LexicalEditor, markdown: string): void {
  editor.update(
    () => {
      $getRoot().clear()
      $importComposerMarkdown(editor, markdown)
    },
    { discrete: true },
  )
}

function exportMarkdown(editor: LexicalEditor): string {
  let markdown = ''
  editor.getEditorState().read(() => {
    markdown = $exportComposerMarkdown(editor, PRESERVED)
  })
  return markdown
}

/** Every inline node in the document, in order, as a short description. */
function describeInline(editor: LexicalEditor): string[] {
  const out: string[] = []
  const walk = (node: LexicalNode) => {
    if ($isDocumentReferenceNode(node)) out.push(`ref:${node.getDisplayName()}|${node.getUri()}`)
    else if ($isLinkNode(node)) out.push(`link:${node.getURL()}`)
    else if ($isTextNode(node)) out.push(`text:${node.getTextContent()}`)
    else if ($isElementNode(node)) node.getChildren().forEach(walk)
  }
  editor.getEditorState().read(() => walk($getRoot()))
  return out
}

describe('DOC_REFERENCE_TRANSFORMER', () => {
  it('sits before LINK in the composer transformers', () => {
    const reference = COMPOSER_TRANSFORMERS.indexOf(DOC_REFERENCE_TRANSFORMER)
    const link = COMPOSER_TRANSFORMERS.indexOf(LINK)
    expect(reference).toBeGreaterThanOrEqual(0)
    expect(reference).toBeLessThan(link)
  })

  it('depends on a node every rich-text editor registers', () => {
    expect(COMPOSER_NODES).toContain(DocumentReferenceNode)
  })

  it('imports a reference as one chip with its address and name', () => {
    const editor = makeEditor()
    importMarkdown(editor, 'Read #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) first.')

    expect(describeInline(editor)).toEqual([
      'text:Read ',
      'ref:scenes/01-opening.md|qtap://Novel%20Drafts/scenes/01-opening.md',
      'text: first.',
    ])
  })

  it('leaves an ordinary link an ordinary link, on either side of a reference', () => {
    const editor = makeEditor()
    importMarkdown(editor, '[site](https://example.com) #[a.md](qtap://S/a.md) [other](https://example.org)')

    expect(describeInline(editor).filter((entry) => !entry.startsWith('text:'))).toEqual([
      'link:https://example.com',
      'ref:a.md|qtap://S/a.md',
      'link:https://example.org',
    ])
  })

  it('does not make a chip of a qtap link with no #', () => {
    const editor = makeEditor()
    importMarkdown(editor, 'see [a.md](qtap://S/a.md)')
    expect(describeInline(editor).some((entry) => entry.startsWith('ref:'))).toBe(false)
  })

  it('does not make a chip of a # link to anywhere but a qtap address', () => {
    const editor = makeEditor()
    importMarkdown(editor, '#[a.md](https://example.com/a.md)')
    expect(describeInline(editor).some((entry) => entry.startsWith('ref:'))).toBe(false)
  })

  it('leaves a heading a heading', () => {
    const editor = makeEditor()
    importMarkdown(editor, '# Chapter One')
    let type = ''
    editor.getEditorState().read(() => {
      type = $getRoot().getFirstChildOrThrow().getType()
    })
    expect(type).toBe('heading')
  })

  it('unescapes the name on the way in and escapes it on the way out', () => {
    const editor = makeEditor()
    const source = String.raw`#[notes [v2\].md](qtap://S/notes%20%5Bv2%5D.md)`
    importMarkdown(editor, source)

    expect(describeInline(editor)).toEqual(['ref:notes [v2].md|qtap://S/notes%20%5Bv2%5D.md'])
    expect(exportMarkdown(editor)).toBe(source)
  })

  it('exports a chip made from the menu, with its trailing space', () => {
    const editor = makeEditor()
    importMarkdown(editor, 'x')
    editor.update(
      () => {
        const paragraph = $getRoot().getFirstChildOrThrow()
        if (!$isElementNode(paragraph)) throw new Error('expected a paragraph')
        paragraph.clear()
        paragraph.append(
          $createDocumentReferenceNode({
            mountPointId: 'mp-1',
            path: 'outline.md',
            uri: 'qtap://Novel%20Drafts/outline.md',
            displayName: 'outline.md',
          }),
        )
      },
      { discrete: true },
    )

    expect(exportMarkdown(editor)).toBe('#[outline.md](qtap://Novel%20Drafts/outline.md)')
  })

  it('survives rich → source → rich: the chip comes back a chip', () => {
    const rich = makeEditor()
    const source = 'Compare #[a.md](qtap://S/a.md) with #[b/c.md](qtap://S/b/c.md), then answer.'
    importMarkdown(rich, source)

    // Rich → source: what the raw-Markdown textarea shows.
    const shown = exportMarkdown(rich)
    expect(shown).toBe(source)

    // Source → rich: toggling back re-imports that text.
    const back = makeEditor()
    importMarkdown(back, shown)
    expect(describeInline(back)).toEqual(describeInline(rich))
    expect(describeInline(back).filter((entry) => entry.startsWith('ref:'))).toHaveLength(2)
    expect(exportMarkdown(back)).toBe(source)
  })

  it('keeps a reference inside a bold run, though the emphasis closes around it', () => {
    // A chip is not text, so it carries no text format: Lexical ends the bold
    // run before it and reopens it after. The reference itself is unharmed.
    const editor = makeEditor()
    importMarkdown(editor, '**see #[a.md](qtap://S/a.md) now**')

    expect(describeInline(editor).filter((entry) => entry.startsWith('ref:'))).toEqual(['ref:a.md|qtap://S/a.md'])
    expect(exportMarkdown(editor)).toBe('**see** #[a.md](qtap://S/a.md) **now**')
  })

  it('reports the Markdown form as the chip\'s text, so a chip alone is not an empty draft', () => {
    const editor = makeEditor()
    importMarkdown(editor, '#[a.md](qtap://S/a.md)')
    let text = ''
    editor.getEditorState().read(() => {
      text = $getRoot().getTextContent()
    })
    expect(text).toBe('#[a.md](qtap://S/a.md)')
  })

  it('round-trips through the editor\'s own JSON', () => {
    const editor = makeEditor()
    importMarkdown(editor, '#[a.md](qtap://S/a.md)')
    const json = JSON.stringify(editor.getEditorState().toJSON())

    const restored = makeEditor()
    restored.setEditorState(restored.parseEditorState(json))

    expect(describeInline(restored)).toEqual(['ref:a.md|qtap://S/a.md'])
  })
})
