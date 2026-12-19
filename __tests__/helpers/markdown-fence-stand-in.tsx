/**
 * A stand-in for `react-markdown`, which is ESM-only and does not load under
 * Jest. It renders prose as paragraphs and hands every fenced block to the
 * host's `pre` override exactly as react-markdown does: a `<code>` element
 * with a `language-…` class and the block's text (trailing newline included).
 *
 * Fences are matched as CommonMark matches them: a fence closes only on a run
 * of the same character at least as long as the one that opened it, so a
 * fence quoted inside a longer one is part of that one's text.
 *
 * Use it from a test's `jest.mock('react-markdown', ...)` factory:
 *
 *   jest.mock('react-markdown', () => require('../../../helpers/markdown-fence-stand-in'))
 */

import React from 'react'

type PreOverride = (props: { children: React.ReactNode; node?: unknown }) => React.ReactNode

interface StandInProps {
  children?: string
  components?: { pre?: PreOverride }
}

type Block = { kind: 'prose'; text: string } | { kind: 'fence'; language: string; code: string }

function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = []
  let prose: string[] = []
  let open: { char: string; length: number; language: string; lines: string[] } | null = null

  const flushProse = () => {
    const text = prose.join('\n').trim()
    if (text) blocks.push({ kind: 'prose', text })
    prose = []
  }

  for (const line of markdown.split('\n')) {
    if (open) {
      const closing = new RegExp(`^\\s*\\${open.char}{${open.length},}\\s*$`)
      if (closing.test(line)) {
        blocks.push({ kind: 'fence', language: open.language, code: open.lines.map((l) => `${l}\n`).join('') })
        open = null
      } else {
        open.lines.push(line)
      }
      continue
    }
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    if (match) {
      flushProse()
      open = { char: match[1][0], length: match[1].length, language: match[2].trim().split(/\s+/)[0] ?? '', lines: [] }
      continue
    }
    prose.push(line)
  }
  flushProse()
  return blocks
}

function ReactMarkdownStandIn({ children = '', components = {} }: StandInProps) {
  return (
    <>
      {blocksOf(children).map((block, i) => {
        if (block.kind === 'prose') return <p key={i}>{block.text}</p>
        const code = (
          <code className={block.language ? `language-${block.language}` : undefined}>{block.code}</code>
        )
        return (
          <React.Fragment key={i}>
            {components.pre ? components.pre({ children: code, node: {} }) : <pre>{code}</pre>}
          </React.Fragment>
        )
      })}
    </>
  )
}

export default ReactMarkdownStandIn
