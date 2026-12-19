/**
 * @jest-environment jsdom
 *
 * The Mermaid renderer hands Mermaid's drawing through confineMermaidSvg:
 * links open in a new tab and images load only from inline data. Mermaid
 * itself is replaced here by a stand-in that returns fixed markup (the real
 * library is ESM-only and large); the markup is the shape Mermaid 13 draws
 * for a `click … href` link and an image shape.
 */

const mockRender = jest.fn()

jest.mock('mermaid', () => ({
  __esModule: true,
  default: {
    registerPlugins: jest.fn(async () => undefined),
    initialize: jest.fn(),
    parse: jest.fn(async () => true),
    render: (...args: unknown[]) => mockRender(...args),
  },
}))
jest.mock('@mermaid-js/plugin-hand-drawn', () => ({ handDrawn: {} }))

import { renderMermaid } from '@/components/chat/diagrams/render-mermaid'

const SVG_OPEN = '<svg id="qt-mermaid-1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">'

describe('renderMermaid', () => {
  beforeEach(() => mockRender.mockReset())

  it('opens a diagram link in a new tab', async () => {
    mockRender.mockResolvedValue({
      svg: `${SVG_OPEN}<a href="https://example.org/"><g class="node"><text>Open the ledger</text></g></a></svg>`,
    })
    const { svg } = await renderMermaid('flowchart TD\n  A[Open the ledger]\n  click A href "https://example.org/"', {
      style: 'clean',
      host: document.body,
    })
    expect(svg).toContain('href="https://example.org/"')
    expect(svg).toContain('target="_blank"')
    expect(svg).toContain('rel="noopener noreferrer"')
  })

  it('drops an image shape that is not inline data', async () => {
    mockRender.mockResolvedValue({
      svg: `${SVG_OPEN}<g><image href="https://elsewhere.example/t.png" width="80" height="80"/><text>hi</text></g></svg>`,
    })
    const { svg } = await renderMermaid('flowchart TD\n  C@{ img: "https://elsewhere.example/t.png", label: "hi" }', {
      style: 'clean',
      host: document.body,
    })
    expect(svg).not.toMatch(/<image|elsewhere\.example/)
    expect(svg).toContain('<text>hi</text>')
  })

  it('returns an ordinary flowchart exactly as Mermaid drew it', async () => {
    const drawn = `${SVG_OPEN}<g class="node"><rect width="40" height="20"/><text>Fill the kettle</text></g></svg>`
    mockRender.mockResolvedValue({ svg: drawn })
    const { svg } = await renderMermaid('flowchart TD\n  A[Fill the kettle]', { style: 'clean', host: document.body })
    expect(svg).toBe(drawn)
  })
})
