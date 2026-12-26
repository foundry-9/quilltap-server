/**
 * @jest-environment jsdom
 */
/**
 * The paint over a chat's search matches: which text is painted, how the paint
 * follows the page, and that each view takes away only its own.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { CONVERSATION_SEARCH_HIGHLIGHT, paintSearchHighlight } from '@/lib/ui/salon/search-highlight'

// jsdom has no CSS Custom Highlight API: a registry and a set of ranges.
class FakeHighlight extends Set<Range> {}

const scope = globalThis as unknown as { CSS?: unknown; Highlight?: unknown }
const realCSS = scope.CSS
const realHighlight = scope.Highlight
let registry: Map<string, FakeHighlight>

beforeEach(() => {
  registry = new Map()
  scope.CSS = { highlights: registry }
  scope.Highlight = FakeHighlight
  document.body.innerHTML = ''
})
afterEach(() => {
  scope.CSS = realCSS
  scope.Highlight = realHighlight
  jest.restoreAllMocks()
})

function container(html: string): HTMLElement {
  const node = document.createElement('div')
  node.innerHTML = html
  document.body.appendChild(node)
  return node
}

const painted = () => [...(registry.get(CONVERSATION_SEARCH_HIGHLIGHT) ?? [])].map((r) => r.toString())
/** Let the observer report and the next frame run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60))

describe('paintSearchHighlight', () => {
  it('paints every match, whatever the case, under the shared name', () => {
    paintSearchHighlight(container('<p>Tea, then more tea.</p><p>TEAPOT</p>'), 'tea')
    expect(painted()).toEqual(['Tea', 'tea', 'TEA'])
  })

  it.each([
    ['config_path', '<p>Set <code>config_path</code> or config_path</p>', ['config_path', 'config_path']],
    ['__init__', '<p>Call <code>__init__</code></p>', ['__init__']],
    ['a*b', '<p>So a*b is c</p>', ['a*b']],
    ['fine', '<p>a <em>fine</em> morning</p>', ['fine']],
    ['__init__', '<p>The initial <code>__init__</code></p>', ['__init__']],
    ['_id', '<p>A candid idea</p>', []],
  ])('paints %j over the page as it is shown', (query, html, expected) => {
    paintSearchHighlight(container(html), query)
    expect(painted()).toEqual(expected)
  })

  it('paints under a name the stylesheet styles', () => {
    const css = readFileSync(join(process.cwd(), 'web/src/styles/_app-rules.css'), 'utf8')
    expect(css).toContain(`::highlight(${CONVERSATION_SEARCH_HIGHLIGHT})`)
  })

  it('passes over what is not transcript', () => {
    paintSearchHighlight(
      container(
        '<p>tea one</p><textarea>tea</textarea><div contenteditable="true"><p>tea</p></div>' +
          '<script>tea</script><style>tea</style>',
      ),
      'tea',
    )
    expect(painted()).toEqual(['tea'])
  })

  it.each([null, '', 't', '  t '])('paints nothing for %j', (query) => {
    const stop = paintSearchHighlight(container('<p>tt tea</p>'), query)
    expect(painted()).toEqual([])
    expect(() => stop()).not.toThrow()
  })

  it('does nothing with no container', () => {
    expect(() => paintSearchHighlight(null, 'tea')()).not.toThrow()
    expect(painted()).toEqual([])
  })

  it('does nothing where the browser cannot highlight', () => {
    const node = container('<p>tea</p>')
    for (const css of [undefined, {}]) {
      scope.CSS = css
      expect(() => paintSearchHighlight(node, 'tea')()).not.toThrow()
    }
    scope.CSS = { highlights: registry }
    scope.Highlight = undefined
    expect(() => paintSearchHighlight(node, 'tea')()).not.toThrow()
    expect(registry.size).toBe(0)
  })

  it('takes away only its own paint', () => {
    const first = paintSearchHighlight(container('<p>tea</p>'), 'tea')
    paintSearchHighlight(container('<p>cake</p>'), 'cake')
    expect(painted()).toEqual(['tea', 'cake'])
    first()
    expect(painted()).toEqual(['cake'])
  })

  it('follows rows as they come, change and go, painting each once', async () => {
    const node = container('<p>tea</p>')
    paintSearchHighlight(node, 'tea')
    const row = document.createElement('p')
    row.textContent = 'more tea'
    node.appendChild(row)
    await settle()
    expect(painted()).toEqual(['tea', 'tea'])
    row.firstChild!.nodeValue = 'coffee'
    await settle()
    expect(painted()).toEqual(['tea'])
  })

  it('stops following once taken away', async () => {
    const node = container('<p>tea</p>')
    const stop = paintSearchHighlight(node, 'tea')
    stop()
    node.appendChild(document.createTextNode('tea'))
    await settle()
    expect(painted()).toEqual([])
  })

  it('cancels a repaint still waiting for its frame', async () => {
    const cancel = jest.spyOn(window, 'cancelAnimationFrame')
    let frame: FrameRequestCallback | null = null
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback
      return 7
    })
    const node = container('<p>tea</p>')
    const stop = paintSearchHighlight(node, 'tea')
    node.appendChild(document.createTextNode('tea'))
    await settle()
    expect(frame).not.toBeNull()
    stop()
    expect(cancel).toHaveBeenCalledWith(7)
  })
})
