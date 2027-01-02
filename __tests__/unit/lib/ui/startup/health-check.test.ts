/**
 * The shared health check: one request for all readers, and polling only while
 * a 409 says something is wrong.
 */

import { getHealthSnapshot, subscribeHealth } from '@/lib/ui/startup/health-check'

const LOCK = { pid: 42, hostname: 'box' }
const BLOCK = { currentVersion: '1.0.0', highestVersion: '2.0.0' }
const healthy = { status: 200 }
const starting = (startupPhase = 'migrations') => ({ status: 503, json: async () => ({ status: 'unhealthy', startupPhase }) })
const conflict = (body: object) => ({ status: 409, json: async () => body })

describe('the health check', () => {
  const realFetch = global.fetch
  const fetchMock = jest.fn()
  let stops: Array<() => void>

  const subscribe = (listener: () => void = () => {}) => {
    const unsubscribe = subscribeHealth(listener)
    // Each reader leaves once, whether the test or the clean-up sends it.
    const stop = () => {
      if (stops.includes(stop)) {
        stops = stops.filter((s) => s !== stop)
        unsubscribe()
      }
    }
    stops.push(stop)
    return stop
  }
  const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms)

  beforeEach(() => {
    jest.useFakeTimers()
    stops = []
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(healthy)
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(async () => {
    // A clean answer settles the shared state, then everyone leaves.
    fetchMock.mockResolvedValue(healthy)
    await tick(10_000)
    stops.forEach((stop) => stop())
    stops = []
    subscribe()
    await tick(10_000)
    stops.forEach((stop) => stop())
    jest.useRealTimers()
  })

  afterAll(() => {
    global.fetch = realFetch
  })

  it('asks once for any number of readers and does not poll a healthy server', async () => {
    const first = jest.fn()
    const second = jest.fn()
    subscribe(first)
    subscribe(second)
    await tick(30_000)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/health')
    expect(getHealthSnapshot()).toEqual({ lockConflict: null, versionBlock: null, fileProblem: null })
    expect(first).toHaveBeenCalled()
    expect(second).toHaveBeenCalled()
  })

  it('polls every five seconds after a 409 and stops once it has cleared', async () => {
    fetchMock.mockResolvedValueOnce(conflict({ lockConflict: LOCK }))
    subscribe()
    await tick()
    expect(getHealthSnapshot()).toEqual({ lockConflict: LOCK, versionBlock: null, fileProblem: null })

    await tick(4999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getHealthSnapshot().lockConflict).toBeNull()

    // One more look to confirm, then quiet.
    await tick(5000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await tick(20_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('reports a version block and keeps a single poller while it lasts', async () => {
    fetchMock.mockResolvedValue(conflict({ versionBlock: BLOCK }))
    subscribe()
    await tick()
    expect(getHealthSnapshot()).toEqual({ lockConflict: null, versionBlock: BLOCK, fileProblem: null })

    await tick(15_000)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('reports a missing file of the instance, polls while it lasts, and clears it', async () => {
    const fileProblem = { file: 'mount-index', cause: 'missing', fileName: 'quilltap-mount-index.db', folder: '/srv/quilltap/data' }
    fetchMock.mockResolvedValueOnce(conflict({ fileProblem }))
    subscribe()
    await tick()
    expect(getHealthSnapshot()).toEqual({ lockConflict: null, versionBlock: null, fileProblem })

    await tick(5000)
    expect(getHealthSnapshot().fileProblem).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([['a missing file', { fileProblem: { file: 'mount-index' } }], ['a version block', { versionBlock: BLOCK }]])(
    'goes on asking while start-up runs after an unlock, and then reports %s', async (_what, stop) => {
      fetchMock.mockResolvedValueOnce(starting('locked')).mockResolvedValueOnce(starting()).mockResolvedValue(conflict(stop))
      subscribe()
      await tick(5000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await tick(5000)
      expect(getHealthSnapshot()).toMatchObject(stop)
    })

  it('goes on asking after a 503 that is not its own, as a proxy answers for a server that is down', async () => {
    fetchMock.mockResolvedValue({ status: 503, json: async () => { throw new SyntaxError('not JSON') } })
    subscribe()
    await tick(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['a start-up that failed', starting('failed')],
    ['a running server with something degraded', { status: 503, json: async () => ({ status: 'degraded', services: {} }) }],
  ])('does not go on asking about %s', async (_what, answer) => {
    fetchMock.mockResolvedValue(answer)
    subscribe()
    await tick(20_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps what it knew while the server does not answer', async () => {
    fetchMock.mockResolvedValueOnce(conflict({ lockConflict: LOCK })).mockRejectedValue(new Error('down'))
    subscribe()
    await tick(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getHealthSnapshot().lockConflict).toEqual(LOCK)
    await tick(5000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stops telling a reader that has left, and keeps polling for the rest', async () => {
    fetchMock.mockResolvedValue(conflict({ lockConflict: LOCK }))
    const gone = jest.fn()
    const leave = subscribe(gone)
    subscribe()
    await tick()
    leave()
    gone.mockClear()
    await tick(5000)
    expect(gone).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('counts a reader that leaves twice once', async () => {
    fetchMock.mockResolvedValue(conflict({ lockConflict: LOCK }))
    const leave = subscribeHealth(() => {})
    subscribe()
    await tick()
    leave()
    leave()
    await tick(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not start polling when the last reader left before the answer came', async () => {
    fetchMock.mockResolvedValue(conflict({ lockConflict: LOCK }))
    const leave = subscribe()
    leave()
    await tick(20_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops polling when the last reader leaves, and asks afresh for the next', async () => {
    fetchMock.mockResolvedValue(conflict({ lockConflict: LOCK }))
    const leave = subscribe()
    await tick()
    leave()
    await tick(20_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    subscribe()
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
