/**
 * DiagramFence — the one door for "is this fenced block a diagram" (#704).
 * It reads the fence react-markdown hands a `pre` override, draws a diagram
 * language through DiagramBlock, and returns null for anything else so the
 * host renders its own code block.
 */

import { render, screen } from '@testing-library/react'
import DiagramFence, { readCodeFence, renderDiagramFence } from '@/components/chat/diagrams/DiagramFence'

jest.mock('@/components/chat/diagrams/DiagramBlock', () => ({
  DiagramBlock: (props: { engine: string; language: string; source: string; style: string; streaming?: boolean }) => (
    <div
      data-testid="diagram"
      data-engine={props.engine}
      data-language={props.language}
      data-style={props.style}
      data-streaming={String(props.streaming)}
    >
      {props.source}
    </div>
  ),
}))

const fence = (language: string | null, code: string) => (
  <code className={language ? `language-${language}` : undefined}>{code}</code>
)

describe('readCodeFence', () => {
  it('reads the language and the text', () => {
    expect(readCodeFence(fence('ts', 'const x = 1\n'))).toEqual({ language: 'ts', code: 'const x = 1\n' })
  })

  it('reads a fence with no language as text', () => {
    expect(readCodeFence(fence(null, 'plain\n'))).toEqual({ language: 'text', code: 'plain\n' })
  })
})

describe('renderDiagramFence', () => {
  it.each([
    ['mermaid', 'mermaid'],
    ['dot', 'graphviz'],
    ['graphviz', 'graphviz'],
    ['svg', 'svg'],
  ])('draws a %s fence with the %s engine, trailing newline trimmed', (language, engine) => {
    render(<>{renderDiagramFence(fence(language, 'source\n'), { style: 'clean' })}</>)
    const drawn = screen.getByTestId('diagram')
    expect(drawn).toHaveAttribute('data-engine', engine)
    expect(drawn).toHaveAttribute('data-language', language)
    expect(drawn).toHaveAttribute('data-style', 'clean')
    expect(drawn).toHaveAttribute('data-streaming', 'false')
    expect(drawn.textContent).toBe('source')
  })

  it('passes the style and the streaming hold through', () => {
    render(<>{renderDiagramFence(fence('mermaid', 'x'), { style: 'handDrawn', streaming: true })}</>)
    expect(screen.getByTestId('diagram')).toHaveAttribute('data-style', 'handDrawn')
    expect(screen.getByTestId('diagram')).toHaveAttribute('data-streaming', 'true')
  })

  it('returns null for ordinary code and for a fence with no language', () => {
    expect(renderDiagramFence(fence('ts', 'const x = 1\n'), { style: 'clean' })).toBeNull()
    expect(renderDiagramFence(fence(null, 'mermaid\n'), { style: 'clean' })).toBeNull()
  })
})

describe('DiagramFence (the lazily loaded form)', () => {
  it('draws a diagram fence', () => {
    render(<DiagramFence preChildren={fence('dot', 'digraph {}')} fallback={<pre>code</pre>} style="clean" />)
    expect(screen.getByTestId('diagram')).toBeInTheDocument()
    expect(screen.queryByText('code')).toBeNull()
  })

  it('shows the host’s code block for anything else', () => {
    render(<DiagramFence preChildren={fence('ts', 'x')} fallback={<pre>code</pre>} style="clean" />)
    expect(screen.queryByTestId('diagram')).toBeNull()
    expect(screen.getByText('code')).toBeInTheDocument()
  })
})
