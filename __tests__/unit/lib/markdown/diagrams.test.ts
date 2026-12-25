/**
 * Unit tests for the shared diagram helpers (lib/markdown/diagrams.ts):
 * which fence languages are diagrams, the lenient `diagramStyle` read, and
 * `hasDiagramFence` — the check that keeps a diagram message off the
 * server-pre-rendered fast path.
 */

import {
  DEFAULT_DIAGRAM_STYLE,
  diagramEngineFor,
  diagramStyleOrDefault,
  hasDiagramFence,
  hasDiagramImageLink,
  isDiagramLinkTarget,
  isRelativeDiagramLinkTarget,
} from '@/lib/markdown/diagrams'

describe('diagramEngineFor', () => {
  it('maps each diagram language to its engine', () => {
    expect(diagramEngineFor('mermaid')).toBe('mermaid')
    expect(diagramEngineFor('dot')).toBe('graphviz')
    expect(diagramEngineFor('graphviz')).toBe('graphviz')
    expect(diagramEngineFor('svg')).toBe('svg')
  })

  it('ignores case and surrounding whitespace', () => {
    expect(diagramEngineFor(' Mermaid ')).toBe('mermaid')
    expect(diagramEngineFor('DOT')).toBe('graphviz')
  })

  it('returns null for ordinary code languages and empty input', () => {
    expect(diagramEngineFor('typescript')).toBeNull()
    expect(diagramEngineFor('text')).toBeNull()
    expect(diagramEngineFor('')).toBeNull()
    expect(diagramEngineFor(null)).toBeNull()
    expect(diagramEngineFor(undefined)).toBeNull()
  })

  it('does not treat Object.prototype keys as languages', () => {
    expect(diagramEngineFor('constructor')).toBeNull()
    expect(diagramEngineFor('toString')).toBeNull()
  })
})

describe('diagramStyleOrDefault', () => {
  it('keeps the two known styles', () => {
    expect(diagramStyleOrDefault('handDrawn')).toBe('handDrawn')
    expect(diagramStyleOrDefault('clean')).toBe('clean')
  })

  it('reads absent and unrecognized values as hand-drawn', () => {
    expect(DEFAULT_DIAGRAM_STYLE).toBe('handDrawn')
    expect(diagramStyleOrDefault(undefined)).toBe('handDrawn')
    expect(diagramStyleOrDefault(null)).toBe('handDrawn')
    expect(diagramStyleOrDefault('sketchy')).toBe('handDrawn')
    expect(diagramStyleOrDefault(42)).toBe('handDrawn')
  })
})

describe('hasDiagramFence', () => {
  it('finds a closed backtick fence', () => {
    expect(hasDiagramFence('Here:\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\nDone.')).toBe(true)
  })

  it('finds closed dot, graphviz and svg fences', () => {
    expect(hasDiagramFence('```dot\ndigraph { a -> b }\n```')).toBe(true)
    expect(hasDiagramFence('```graphviz\ngraph { a -- b }\n```')).toBe(true)
    expect(hasDiagramFence('```svg\n<svg></svg>\n```')).toBe(true)
  })

  it('finds a closed tilde fence', () => {
    expect(hasDiagramFence('~~~mermaid\nflowchart TD\n  A --> B\n~~~')).toBe(true)
  })

  it('accepts a longer closing fence and an info string after the language', () => {
    expect(hasDiagramFence('````mermaid title="x"\nflowchart TD\n````')).toBe(true)
    expect(hasDiagramFence('```mermaid\nflowchart TD\n`````')).toBe(true)
  })

  it('finds a fence inside a blockquote', () => {
    expect(hasDiagramFence('> ```mermaid\n> flowchart TD\n> ```')).toBe(true)
  })

  it('ignores an unterminated fence (a message still streaming)', () => {
    expect(hasDiagramFence('Sketching…\n\n```mermaid\nflowchart TD\n  A --> B')).toBe(false)
  })

  it('does not let a shorter or different fence close it', () => {
    expect(hasDiagramFence('````mermaid\nflowchart TD\n```')).toBe(false)
    expect(hasDiagramFence('```mermaid\nflowchart TD\n~~~')).toBe(false)
  })

  it('ignores ordinary code fences', () => {
    expect(hasDiagramFence('```ts\nconst x = 1\n```')).toBe(false)
    expect(hasDiagramFence('```\nplain\n```')).toBe(false)
  })

  it('ignores a diagram fence quoted inside another fence', () => {
    const quoted = '````markdown\n```mermaid\nflowchart TD\n```\n````'
    expect(hasDiagramFence(quoted)).toBe(false)
  })

  it('ignores mermaid mentioned in prose or an inline code span', () => {
    expect(hasDiagramFence('I could draw it in mermaid if you like.')).toBe(false)
    expect(hasDiagramFence('Use `mermaid` or ```mermaid``` inline.')).toBe(false)
  })

  it('finds a diagram fence that follows an ordinary one', () => {
    expect(hasDiagramFence('```ts\nx\n```\n\n```svg\n<svg/>\n```')).toBe(true)
  })

  it('handles empty input', () => {
    expect(hasDiagramFence('')).toBe(false)
  })
})

describe('diagram image links (#768)', () => {
  it.each([
    ['qtap://Notes/diagrams/flow.mmd', true],
    ['qtap://Notes/graph.dot#top', true],
    ['https://example.com/logo.svg', true],
    ['http://example.com/g.gv?raw=1', true],
    ['https://example.com/photo.png', false],
    ['../diagrams/flow.mmd', false],
    ['data:image/svg+xml;base64,AAAA', false],
    ['ftp://example.com/flow.mmd', false],
    ['', false],
  ])('%s → %s', (src, expected) => {
    expect(isDiagramLinkTarget(src)).toBe(expected)
  })

  it('finds an image link to a diagram file, and only that', () => {
    expect(hasDiagramImageLink('See ![the flow](qtap://Notes/flow.mmd) above.')).toBe(true)
    expect(hasDiagramImageLink('![logo](<https://example.com/logo.svg>)')).toBe(true)
    expect(hasDiagramImageLink('A [link](qtap://Notes/flow.mmd), not an image.')).toBe(false)
    expect(hasDiagramImageLink('![photo](https://example.com/cat.png)')).toBe(false)
    expect(hasDiagramImageLink('![rel](diagrams/flow.mmd)')).toBe(false)
  })
})

describe('isRelativeDiagramLinkTarget (#769)', () => {
  it.each([
    ['flow.mmd', true],
    ['./flow.mmd', true],
    ['../diagrams/flow.svg', true],
    ['diagrams/My%20Flow.dot', true],
    ['graph.gv#top', true],
    // An address with a scheme is not relative, whatever it names.
    ['qtap://Notes/flow.mmd', false],
    ['https://example.com/flow.mmd', false],
    ['data:image/svg+xml;base64,AAAA.svg', false],
    ['C:\\diagrams\\flow.mmd', false],
    // Neither is a root-relative or protocol-relative one.
    ['/diagrams/flow.mmd', false],
    ['//example.com/flow.mmd', false],
    ['\\\\share\\flow.mmd', false],
    // A relative path to anything else is left alone.
    ['../photos/cat.png', false],
    ['notes.md', false],
    ['#flow.mmd', false],
    ['', false],
  ])('%s → %s', (src, expected) => {
    expect(isRelativeDiagramLinkTarget(src)).toBe(expected)
  })

  it('is never also an absolute diagram link', () => {
    for (const src of ['flow.mmd', '../diagrams/flow.svg', 'qtap://Notes/flow.mmd', 'https://example.com/a.dot']) {
      expect(isDiagramLinkTarget(src) && isRelativeDiagramLinkTarget(src)).toBe(false)
    }
  })
})
