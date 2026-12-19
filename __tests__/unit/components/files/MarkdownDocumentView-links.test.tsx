/**
 * Links in MarkdownDocumentView (the Scriptorium preview and Document Mode's
 * Read view). The view lives in the workspace, so a web or mail link opens
 * in a new tab rather than replacing it; an in-page `#anchor` stays in place,
 * and a relative link stays a button that opens the file in Quilltap.
 *
 * react-markdown is ESM-only, so a stand-in hands each `[text](href)` in the
 * content to the host's `a` override, as react-markdown does.
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import MarkdownDocumentView from '@/components/files/FilePreview/MarkdownDocumentView'

jest.mock('react-markdown', () => {
  type LinkOverride = (props: { href: string; children: React.ReactNode; node?: unknown }) => React.ReactNode
  return {
    __esModule: true,
    default: ({ children = '', components = {} }: { children?: string; components?: { a?: LinkOverride } }) => (
      <p>
        {Array.from(children.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)).map(([, text, href], i) => (
          <React.Fragment key={i}>{components.a ? components.a({ href, children: text, node: {} }) : null}</React.Fragment>
        ))}
      </p>
    ),
  }
})
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }))
jest.mock('remark-math', () => ({ __esModule: true, default: () => {} }))
jest.mock('rehype-katex', () => ({ __esModule: true, default: () => {} }))
jest.mock('@/components/qtap/QtapLink', () => ({ QtapLink: () => null }))
jest.mock('@/components/chat/diagrams/DiagramBlock', () => ({ DiagramBlock: () => null }))

describe('MarkdownDocumentView links', () => {
  it('opens web and mail links in a new tab', () => {
    const { container } = render(
      <MarkdownDocumentView content={'[Site](https://example.org/page) [Mail](mailto:someone@example.org) [Plain](http://example.org/)'} />,
    )
    for (const name of ['Site', 'Mail', 'Plain']) {
      const link = screen.getByText(name, { selector: 'a' })
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
    expect(container.querySelectorAll('a')).toHaveLength(3)
  })

  it('keeps an in-page anchor in the same tab', () => {
    render(<MarkdownDocumentView content={'[Up](#top)'} />)
    const link = screen.getByText('Up', { selector: 'a' })
    expect(link).toHaveAttribute('href', '#top')
    expect(link).not.toHaveAttribute('target')
  })

  it('keeps a relative link as a button handled inside Quilltap', () => {
    const { container } = render(<MarkdownDocumentView content={'[Notes](notes.md)'} />)
    expect(screen.getByRole('button', { name: 'Notes' })).toBeInTheDocument()
    expect(container.querySelector('a')).toBeNull()
  })
})
