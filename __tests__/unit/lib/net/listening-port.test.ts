/**
 * The listening port (`lib/net/listening-port.ts`): what `server/main.ts`
 * listens on, the instance lock records and the Almanack prints.
 */

import { DEFAULT_PORT, resolveListeningPort } from '@/lib/net/listening-port'

describe('resolveListeningPort', () => {
  const savedPort = process.env.PORT

  afterEach(() => {
    if (savedPort === undefined) delete process.env.PORT
    else process.env.PORT = savedPort
  })

  it.each(['', '  '])('reads a blank PORT (%j) as the default', (raw) => {
    expect(resolveListeningPort(raw)).toBe(3000)
  })

  it.each([['3005', 3005], [' 3005 ', 3005], ['1', 1], ['65535', 65535]])('reads %j as %d', (raw, port) => {
    expect(resolveListeningPort(raw)).toBe(port)
  })

  it.each(['0', '-1', '3.5', '65536', 'banana', '3000x'])('has no port for %j', (raw) => {
    expect(resolveListeningPort(raw)).toBeUndefined()
  })

  it('reads the environment when it is given nothing', () => {
    process.env.PORT = '3007'
    expect(resolveListeningPort()).toBe(3007)
    delete process.env.PORT
    expect(resolveListeningPort()).toBe(DEFAULT_PORT)
  })
})
