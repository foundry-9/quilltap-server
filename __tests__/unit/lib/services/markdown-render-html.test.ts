/**
 * The Markdown pipeline after its move out of the server's service (5.0 port,
 * row A7): `lib/services/markdown-render-html.ts` holds it, browser-safe, and
 * `lib/services/markdown-renderer.service.ts` calls it and adds the logger.
 *
 * Two halves. The real pipeline is ESM-only and does not load under Jest, so
 * the first half runs it in a Node process of its own (under tsx) and compares
 * what the service returns with what the pipeline returns, byte for byte. The
 * second half is the service's own part, with the pipeline replaced: it hands
 * its arguments on unchanged, and on a failure it logs and falls back.
 */

import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { renderMarkdownToHtml } from '@/lib/services/markdown-renderer.service'
import { renderMarkdownHtml, markdownFallbackHtml } from '@/lib/services/markdown-render-html'
import { logger } from '@/lib/logger'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('@/lib/services/markdown-render-html', () => ({
  renderMarkdownHtml: jest.fn(),
  markdownFallbackHtml: jest.fn(),
}))

const pipeline = renderMarkdownHtml as jest.MockedFunction<typeof renderMarkdownHtml>
const fallback = markdownFallbackHtml as jest.MockedFunction<typeof markdownFallbackHtml>
const logError = logger.error as jest.MockedFunction<typeof logger.error>

const SCRIPT = path.join(__dirname, 'markdown-render-html.script.ts')

interface Case {
  content: string
  options?: Record<string, unknown>
}

interface Rendered {
  pipeline: string
  service: string
  fallback: string
}

/** Made-up text, one case per thing the pipeline does. */
const CASES: Case[] = [
  { content: '# The Tide Table\n\nThe ferry leaves at **nine**.\nBring a lantern.\n\n- oars\n- [x] rope\n\n~~No dogs.~~' },
  { content: '\tThe lamplighter paused. "Good evening," he said. ((be right back)) {What a peculiar fog.} [He tips his hat.]\n\n// stepping out for tea' },
  { content: 'The root is $$\\sqrt{x}$$ and the half is \\(\\frac{a}{2}\\).' },
  { content: '```js\nconst tide = 9;\n```\n\n```\nplain words\n```\n\n```mermaid\ngraph TD; Quay-->Ferry;\n```' },
  { content: '| Port | Tide |\n|:---:|---|\n| North | High |\n\n[the almanac](https://example.com/almanac) [the Salon](/salon) qtap://doc/notes/tides.md [trap](javascript:alert(1)) ![map](images/map.webp)' },
  { content: 'Before <script>window.pwned = true</script> <b onclick="steal()">bold</b> after. A note[^1].\n\n[^1]: The footnote.' },
  {
    content: '+The fog rolled in.+\n\n«Bonsoir, madame.»\n\nThe sign read "closed" all week.',
    options: {
      renderingPatterns: [{ pattern: '\\+[^+]+\\+', className: 'qt-chat-narration' }],
      dialogueDetection: { openingChars: ['«'], closingChars: ['»'], className: 'qt-chat-dialogue' },
      displayQuotes: true,
    },
  },
  { content: 'The sign read "closed" all week.', options: { renderingPatterns: [], dialogueDetection: null, displayQuotes: true } },
  { content: '| Port | Tide |\n|---|---|\n| one<br>more | a <b>b</b><br />c |\n\nOutside<br>a table.' },
  { content: '' },
]

describe('the pipeline and the service, for real', () => {
  let rendered: Rendered[]

  beforeAll(() => {
    const out = execFileSync(process.execPath, ['--import', 'tsx', SCRIPT, JSON.stringify(CASES)], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'test' },
    })
    rendered = JSON.parse(out) as Rendered[]
  }, 60_000)

  it('renders every case', () => {
    expect(rendered).toHaveLength(CASES.length)
  })

  it.each(CASES.map((entry, index) => [index, entry.content.slice(0, 40)] as const))(
    'the service returns the pipeline’s HTML, case %i (%j)',
    (index) => {
      expect(rendered[index].service).toBe(rendered[index].pipeline)
    },
  )

  it('is the pipeline it was: GFM, single-newline breaks, roleplay spans, math, highlighting, safe links', () => {
    const [prose, roleplay, math, code, links, raw, template, defaults, brokenCells, empty] = rendered.map((entry) => entry.pipeline)
    expect(prose).toContain('<h1>The Tide Table</h1>')
    expect(prose).toContain('The ferry leaves at <strong>nine</strong>.<br>\nBring a lantern.')
    expect(prose).toContain('<li class="task-list-item"><input type="checkbox" checked disabled> rope</li>')
    expect(prose).toContain('<del>No dogs.</del>')
    expect(roleplay).toBe(
      '<p>The lamplighter paused. <span class="qt-chat-dialogue">"Good evening,"</span> he said. ' +
        '<span class="qt-chat-ooc">((be right back))</span> <span class="qt-chat-inner-monologue">{What a peculiar fog.}</span> ' +
        '<span class="qt-chat-narration">[He tips his hat.]</span></p>\n' +
        '<p><span class="qt-chat-ooc">// stepping out for tea</span></p>',
    )
    expect(math.match(/<span class="katex">/g)).toHaveLength(2)
    expect(math).toContain('<annotation encoding="application/x-tex">\\sqrt{x}</annotation>')
    expect(code).toContain('<pre><code class="hljs language-js"><span class="hljs-keyword">const</span> tide = <span class="hljs-number">9</span>;\n</code></pre>')
    expect(code).toContain('<pre><code>plain words\n</code></pre>')
    expect(code).toContain('<code class="hljs language-mermaid">')
    expect(links).toContain('<th align="center">Port</th>')
    expect(links).toContain('<a href="https://example.com/almanac" rel="noopener noreferrer" target="_blank">the almanac</a>')
    expect(links).toContain('<a href="/salon" rel="noopener noreferrer">the Salon</a>')
    expect(links).toContain('<a href="qtap://doc/notes/tides.md" rel="noopener noreferrer">qtap://doc/notes/tides.md</a>')
    expect(links).toContain('<a href="">trap</a>')
    expect(links).toContain('<img src="images/map.webp" alt="map">')
    expect(raw).not.toMatch(/<script|<b\b|onclick/)
    expect(raw).toContain('<section data-footnotes class="footnotes">')
    expect(template).toContain('<span class="qt-chat-narration">+The fog rolled in.+</span>')
    expect(template).toContain('<p class="qt-chat-dialogue">«Bonsoir, madame.»</p>')
    expect(template).toContain('\u201cclosed\u201d')
    // Empty patterns and a null detection mean the defaults, which match a
    // curled quote as well as a straight one.
    expect(defaults).toBe('<p>The sign read <span class="qt-chat-dialogue">\u201cclosed\u201d</span> all week.</p>')
    // The one piece of raw HTML kept: a line break in a table cell, which has no other.
    expect(brokenCells).toContain('<td>one<br>more</td>')
    expect(brokenCells).toContain('<td>a b<br>c</td>')
    expect(brokenCells).toContain('<p>Outsidea table.</p>')
    expect(empty).toBe('')
  })

  it('falls back to the content as one escaped paragraph', () => {
    expect(rendered[5].fallback).toBe(
      '<p>Before &lt;script&gt;window.pwned = true&lt;/script&gt; &lt;b onclick=&quot;steal()&quot;&gt;bold&lt;/b&gt; after. A note[^1].\n\n[^1]: The footnote.</p>',
    )
  })
})

describe('the service’s own part', () => {
  beforeEach(() => {
    pipeline.mockReset()
    fallback.mockReset()
    logError.mockReset()
  })

  it('hands the content and the options to the pipeline and returns its HTML', async () => {
    pipeline.mockResolvedValue('<p>from the pipeline</p>')
    const options = { renderingPatterns: [{ pattern: 'x', className: 'qt-chat-ooc' }], dialogueDetection: null, displayQuotes: true }

    await expect(renderMarkdownToHtml('The gaslight flickered.', options)).resolves.toBe('<p>from the pipeline</p>')

    expect(pipeline).toHaveBeenCalledTimes(1)
    expect(pipeline.mock.calls[0][0]).toBe('The gaslight flickered.')
    expect(pipeline.mock.calls[0][1]).toBe(options)
    expect(logError).not.toHaveBeenCalled()
    expect(fallback).not.toHaveBeenCalled()
  })

  it('passes empty options when none are given', async () => {
    pipeline.mockResolvedValue('')
    await renderMarkdownToHtml('The gaslight flickered.')
    expect(pipeline).toHaveBeenCalledWith('The gaslight flickered.', {})
  })

  it('logs a failure through the logger and returns the fallback', async () => {
    const failure = new Error('the press jammed')
    pipeline.mockRejectedValue(failure)
    fallback.mockReturnValue('<p>the fallback</p>')

    await expect(renderMarkdownToHtml('A <b>jammed</b> page', {})).resolves.toBe('<p>the fallback</p>')

    expect(fallback).toHaveBeenCalledWith('A <b>jammed</b> page')
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith('[MarkdownRenderer] Failed to render markdown', { contentLength: 20 }, failure)
  })

  it('logs what is not an Error as one', async () => {
    pipeline.mockRejectedValue('a bare string')
    fallback.mockReturnValue('<p>the fallback</p>')

    await renderMarkdownToHtml('page', {})

    expect(logError.mock.calls[0][2]).toBeInstanceOf(Error)
  })
})
