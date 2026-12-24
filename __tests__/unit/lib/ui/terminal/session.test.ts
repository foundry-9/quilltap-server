/** A terminal's replay buffer and stream address. */

import { appendReplay, terminalStreamUrl } from '@/lib/ui/terminal/session'

const LIMIT = 512 * 1024
const g = globalThis as any

describe('appendReplay', () => {
  it('keeps everything up to the limit', () => {
    expect(appendReplay('ab', 'cd')).toBe('abcd')
    expect(appendReplay('a'.repeat(LIMIT - 1), 'b')).toHaveLength(LIMIT)
  })

  it('keeps the newest part past the limit', () => {
    const out = appendReplay('x' + 'a'.repeat(LIMIT - 1), 'yz')
    expect(out).toHaveLength(LIMIT)
    expect(out.startsWith('aa')).toBe(true)
    expect(out.endsWith('ayz')).toBe(true)
  })
})

describe('terminalStreamUrl', () => {
  afterEach(() => delete g.window)

  it.each([
    ['http:', 'ws'],
    ['https:', 'wss'],
  ])('matches a %s page with %s', (protocol, scheme) => {
    g.window = { location: { protocol, host: 'box.test:3000' } }
    expect(terminalStreamUrl('s-1')).toBe(`${scheme}://box.test:3000/api/v1/terminals/s-1/stream`)
  })
})
