/**
 * The ProseMirror schema of the Quilltap editor.
 *
 * It mirrors, node for node, the tree today's Lexical editor builds from
 * Markdown (`COMPOSER_NODES`, `components/chat/lexical/nodes.ts`), because
 * that tree is what the Markdown written to a user's files is exported from:
 * `tree.ts` maps one onto the other with nothing lost, and the export itself
 * stays the code React saves with (`@/lib/editor/markdown-codec`).
 *
 * So the shapes here are Lexical's, not CommonMark's:
 *  - every source line is its own block, and a blank line is an empty
 *    paragraph;
 *  - a quote holds inline content, its lines separated by line breaks;
 *  - a list holds items, and a nested list sits in an item of its own
 *    (`list_nest`) after the item it belongs under, never inside that item;
 *  - a table cell holds paragraphs.
 *
 * The DOM each node draws is the DOM Lexical draws under `composerTheme`
 * (`components/chat/lexical/theme.ts`), class for class, so the shared sheets
 * and every theme style this editor as they style React's.
 */

import { Schema, type DOMOutputSpec, type MarkSpec, type Node as PMNode, type NodeSpec } from 'prosemirror-model'

import { formatDocReference } from '@/lib/chat/parse-doc-references'

/** Lexical's `TableCellHeaderStates`. */
export const CELL_NO_STATUS = 0
export const CELL_HEADER_ROW = 1

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },

  paragraph: {
    group: 'block',
    content: 'inline*',
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', { class: 'qt-lexical-paragraph' }, 0],
  },

  heading: {
    group: 'block',
    content: 'inline*',
    attrs: { tag: { default: 'h1' } },
    defining: true,
    parseDOM: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => ({ tag, attrs: { tag } })),
    toDOM: (node) => [node.attrs['tag'] as string, { class: `qt-lexical-${node.attrs['tag'] as string}` }, 0],
  },

  quote: {
    group: 'block',
    content: 'inline*',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', { class: 'qt-lexical-blockquote' }, 0],
  },

  code_block: {
    group: 'block',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    attrs: {
      /** The fence's language, or null. */
      language: { default: null },
      /** The fence as written when it is not three backticks (Lexical's `mdCodeFence`). */
      fence: { default: null },
      /** The rest of the fence's info string (Lexical's `mdCodeMeta`). */
      meta: { default: null },
    },
    parseDOM: [
      { tag: 'pre', preserveWhitespace: 'full' },
      // Ahead of the inline `code` format, which is drawn with the same tag.
      {
        tag: 'code.qt-lexical-code-block',
        preserveWhitespace: 'full',
        priority: 60,
        getAttrs: (dom) => ({ language: dom.getAttribute('data-language') }),
      },
    ],
    toDOM: (node) => {
      const language = node.attrs['language'] as string | null
      return [
        'code',
        {
          class: 'qt-lexical-code-block',
          spellcheck: 'false',
          ...(language ? { 'data-language': language, 'data-highlight-language': language } : {}),
        },
        0,
      ]
    },
  },

  list: {
    group: 'block',
    content: '(list_item | list_nest)+',
    attrs: {
      /** `bullet`, `number` or `check`. */
      listType: { default: 'bullet' },
      /** The first number of a numbered list. */
      start: { default: 1 },
      /** The bullet as written when it is not `-` (Lexical's `mdListMarker`). */
      marker: { default: null },
    },
    parseDOM: [
      { tag: 'ul.qt-lexical-checklist', attrs: { listType: 'check' }, priority: 60 },
      { tag: 'ul', attrs: { listType: 'bullet' } },
      {
        tag: 'ol',
        getAttrs: (dom) => {
          const start = Number(dom.getAttribute('start') ?? '1')
          return { listType: 'number', start: Number.isInteger(start) && start >= 0 ? start : 1 }
        },
      },
    ],
    toDOM: (node) => listDOM(node),
  },

  list_item: {
    content: 'inline*',
    attrs: {
      /** `true` or `false` in a check list; null in any other. */
      checked: { default: null },
    },
    defining: true,
    parseDOM: [
      {
        tag: 'li',
        getAttrs: (dom) => ({
          checked: dom.getAttribute('role') === 'checkbox' ? dom.getAttribute('aria-checked') === 'true' : null,
        }),
      },
    ],
    toDOM: (node) => {
      const checked = node.attrs['checked'] as boolean | null
      if (checked === null) return ['li', { class: 'qt-lexical-li' }, 0]
      return [
        'li',
        {
          class: `qt-lexical-li ${checked ? 'qt-lexical-li-checked' : 'qt-lexical-li-unchecked'}`,
          role: 'checkbox',
          tabindex: '-1',
          'aria-checked': checked ? 'true' : 'false',
        },
        0,
      ]
    },
  },

  /** The item Lexical wraps a nested list in. It holds that list and nothing else. */
  list_nest: {
    content: 'list',
    parseDOM: [{ tag: 'li.qt-lexical-li-nested', priority: 60 }],
    toDOM: () => ['li', { class: 'qt-lexical-li qt-lexical-li-nested' }, 0],
  },

  table: {
    group: 'block',
    content: 'table_row+',
    isolating: true,
    parseDOM: [{ tag: 'table' }],
    toDOM: () => ['table', ['tbody', 0]],
  },

  table_row: {
    content: 'table_cell+',
    parseDOM: [{ tag: 'tr' }],
    toDOM: () => ['tr', 0],
  },

  table_cell: {
    content: 'paragraph+',
    isolating: true,
    attrs: { headerState: { default: CELL_NO_STATUS } },
    parseDOM: [
      { tag: 'td', attrs: { headerState: CELL_NO_STATUS } },
      { tag: 'th', attrs: { headerState: CELL_HEADER_ROW } },
    ],
    toDOM: (node) => [(node.attrs['headerState'] as number) !== CELL_NO_STATUS ? 'th' : 'td', 0],
  },

  text: { group: 'inline' },

  line_break: {
    group: 'inline',
    inline: true,
    selectable: false,
    linebreakReplacement: true,
    attrs: {
      /** The Markdown hard break it was written as (Lexical's `mdHardLineBreak`): spaces or a backslash, or null. */
      hard: { default: null },
    },
    leafText: () => '\n',
    parseDOM: [{ tag: 'br', getAttrs: (dom) => ({ hard: dom.getAttribute('data-md-break') }) }],
    toDOM: (node) => {
      const hard = node.attrs['hard'] as string | null
      return hard ? ['br', { 'data-md-break': hard }] : ['br']
    },
  },

  /**
   * A `#` document reference: `#[name](qtap://…)` in Markdown, a chip in the
   * editor (`DocumentReferenceNode`). The store id and path are known only to
   * a chip made from the menu; Markdown carries the address and the name.
   */
  doc_ref: {
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    draggable: false,
    // As plain text a chip is its Markdown, as React's node says of itself.
    leafText: (node) =>
      formatDocReference({ uri: node.attrs['uri'] as string, displayName: node.attrs['displayName'] as string }),
    attrs: {
      uri: { default: '' },
      displayName: { default: '' },
      mountPointId: { default: '' },
      path: { default: '' },
    },
    parseDOM: [
      {
        tag: 'span[data-doc-ref-uri]',
        getAttrs: (dom) => ({
          uri: dom.getAttribute('data-doc-ref-uri') ?? '',
          displayName: dom.getAttribute('data-doc-ref-name') ?? '',
          mountPointId: dom.getAttribute('data-doc-ref-mount') ?? '',
          path: dom.getAttribute('data-doc-ref-path') ?? '',
        }),
      },
    ],
    toDOM: (node) => docRefDOM(node),
  },
}

function listDOM(node: PMNode): DOMOutputSpec {
  const listType = node.attrs['listType'] as string
  if (listType === 'number') {
    const start = node.attrs['start'] as number
    return ['ol', { class: 'qt-lexical-ol', ...(start !== 1 ? { start: String(start) } : {}) }, 0]
  }
  return ['ul', { class: listType === 'check' ? 'qt-lexical-ul qt-lexical-checklist' : 'qt-lexical-ul' }, 0]
}

function docRefDOM(node: PMNode): DOMOutputSpec {
  const name = node.attrs['displayName'] as string
  return [
    'span',
    {
      class: 'qt-doc-ref-chip',
      'data-doc-ref-uri': node.attrs['uri'] as string,
      'data-doc-ref-name': name,
      'data-doc-ref-mount': node.attrs['mountPointId'] as string,
      'data-doc-ref-path': node.attrs['path'] as string,
      title: node.attrs['uri'] as string,
      contenteditable: 'false',
    },
    `#${name}`,
  ]
}

/** A format the theme gives no class: Lexical draws its bare tag. */
const bare = (tag: string): MarkSpec => ({
  parseDOM: [{ tag }],
  toDOM: () => [tag, 0],
})

/**
 * Lexical's text formats, in the order of their bits. The tag and class of
 * each are what Lexical's `TextNode` draws under `composerTheme`; a format the
 * theme gives no class draws a bare tag.
 */
const marks: Record<string, MarkSpec> = {
  bold: {
    parseDOM: [{ tag: 'strong' }, { tag: 'b' }],
    toDOM: () => ['strong', { class: 'qt-lexical-bold' }, 0],
  },
  italic: {
    parseDOM: [{ tag: 'em' }, { tag: 'i' }],
    toDOM: () => ['em', { class: 'qt-lexical-italic' }, 0],
  },
  strikethrough: {
    parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'span.qt-lexical-strikethrough' }],
    toDOM: () => ['span', { class: 'qt-lexical-strikethrough' }, 0],
  },
  underline: {
    parseDOM: [{ tag: 'u' }, { tag: 'span.qt-lexical-underline' }],
    toDOM: () => ['span', { class: 'qt-lexical-underline' }, 0],
  },
  code: {
    excludes: '',
    parseDOM: [{ tag: 'code' }],
    toDOM: () => ['code', { class: 'qt-lexical-code', spellcheck: 'false' }, 0],
  },
  subscript: bare('sub'),
  superscript: bare('sup'),
  highlight: {
    parseDOM: [{ tag: 'mark' }],
    toDOM: () => ['mark', 0],
  },
  /**
   * Lexical's `LinkNode`, an element there and a mark here. `id` tells two
   * links apart that sit side by side with the same address, which a mark
   * would otherwise fuse into one; it is never written anywhere.
   */
  link: {
    attrs: {
      url: { default: '' },
      title: { default: null },
      rel: { default: null },
      target: { default: null },
      id: { default: 0 },
    },
    inclusive: false,
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs: (dom) => ({
          url: dom.getAttribute('href') ?? '',
          title: dom.getAttribute('title'),
          rel: null,
          target: null,
          id: freshLinkId(),
        }),
      },
    ],
    toDOM: (mark) => {
      const title = mark.attrs['title'] as string | null
      return [
        'a',
        { class: 'qt-lexical-link', href: mark.attrs['url'] as string, ...(title ? { title } : {}) },
        0,
      ]
    },
  },
}

let lastLinkId = 1_000_000

/**
 * A number for a link made after the document was loaded (typed, pasted),
 * above every number the load gives out.
 */
export function freshLinkId(): number {
  lastLinkId += 1
  return lastLinkId
}

export const editorSchema = new Schema({ nodes, marks })

/** Lexical's format bit of each mark (`TEXT_TYPE_TO_FORMAT`). */
export const FORMAT_BITS: ReadonlyArray<readonly [name: string, bit: number]> = [
  ['bold', 1],
  ['italic', 2],
  ['strikethrough', 4],
  ['underline', 8],
  ['code', 16],
  ['subscript', 32],
  ['superscript', 64],
  ['highlight', 128],
]
