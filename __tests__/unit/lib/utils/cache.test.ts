/**
 * createCache: LRU order (a `get` hit and a `set` refresh, `peek` does not),
 * TTL fixed or by value, `keys` and `size` count only live entries, and the
 * entries are one per process.
 */

import { createCache } from '@/lib/utils/cache'

describe('createCache', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('stores, reads, deletes and clears', () => {
    const cache = createCache<number>('test.basic')
    cache.set('a', 1)
    cache.set('b', 2)
    expect(cache.get('a')).toBe(1)
    expect(cache.size).toBe(2)

    cache.delete('a')
    expect(cache.get('a')).toBeUndefined()
    expect(cache.size).toBe(1)

    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('remembers null as a value', () => {
    const cache = createCache<number | null>('test.null')
    cache.set('miss', null)
    expect(cache.get('miss')).toBeNull()
    expect(cache.get('absent')).toBeUndefined()
  })

  describe('LRU order', () => {
    it('evicts the least recently set entry beyond maxEntries', () => {
      const cache = createCache<number>('test.lru.set', { maxEntries: 2 })
      cache.set('a', 1)
      cache.set('b', 2)
      cache.set('c', 3)
      expect(cache.keys()).toEqual(['b', 'c'])
      expect(cache.get('a')).toBeUndefined()
    })

    it('a get hit makes the key the most recent', () => {
      const cache = createCache<number>('test.lru.get', { maxEntries: 2 })
      cache.set('a', 1)
      cache.set('b', 2)
      expect(cache.get('a')).toBe(1)
      cache.set('c', 3)
      expect(cache.keys()).toEqual(['a', 'c'])
    })

    it('setting an existing key makes it the most recent without evicting another', () => {
      const cache = createCache<number>('test.lru.reset', { maxEntries: 2 })
      cache.set('a', 1)
      cache.set('b', 2)
      cache.set('a', 10)
      expect(cache.keys()).toEqual(['b', 'a'])
      cache.set('c', 3)
      expect(cache.keys()).toEqual(['a', 'c'])
      expect(cache.get('a')).toBe(10)
    })

    it('peek reads without touching the order', () => {
      const cache = createCache<number>('test.lru.peek', { maxEntries: 2 })
      cache.set('a', 1)
      cache.set('b', 2)
      expect(cache.peek('a')).toBe(1)
      cache.set('c', 3)
      expect(cache.keys()).toEqual(['b', 'c'])
      expect(cache.peek('a')).toBeUndefined()
    })
  })

  describe('TTL', () => {
    it('expires an entry once more than ttlMs has passed', () => {
      jest.useFakeTimers({ now: 1_000_000 })
      const cache = createCache<string>('test.ttl.fixed', { ttlMs: 1000 })
      cache.set('k', 'v')

      jest.setSystemTime(1_001_000)
      expect(cache.get('k')).toBe('v')

      jest.setSystemTime(1_001_001)
      expect(cache.get('k')).toBeUndefined()
      expect(cache.size).toBe(0)
    })

    it('takes the ttl from the value', () => {
      jest.useFakeTimers({ now: 0 })
      const cache = createCache<{ ok: boolean }>('test.ttl.byValue', {
        ttlMs: (value) => (value.ok ? 10_000 : 100),
      })
      cache.set('good', { ok: true })
      cache.set('bad', { ok: false })

      jest.setSystemTime(500)
      expect(cache.get('bad')).toBeUndefined()
      expect(cache.get('good')).toEqual({ ok: true })

      jest.setSystemTime(10_001)
      expect(cache.get('good')).toBeUndefined()
    })

    it('stores nothing for a ttl of zero or less, and drops the old entry', () => {
      const cache = createCache<number>('test.ttl.zero', { ttlMs: (value) => (value < 0 ? 0 : 1000) })
      cache.set('k', 1)
      cache.set('k', -1)
      expect(cache.get('k')).toBeUndefined()
      expect(cache.size).toBe(0)
    })

    it('peek answers undefined for an expired entry', () => {
      jest.useFakeTimers({ now: 0 })
      const cache = createCache<number>('test.ttl.peek', { ttlMs: 10 })
      cache.set('k', 1)
      jest.setSystemTime(11)
      expect(cache.peek('k')).toBeUndefined()
    })

    it('size and keys count only live entries', () => {
      jest.useFakeTimers({ now: 0 })
      const cache = createCache<number>('test.ttl.size', { ttlMs: (value) => value })
      cache.set('short', 10)
      cache.set('long', 1000)
      jest.setSystemTime(11)
      expect(cache.size).toBe(1)
      expect(cache.keys()).toEqual(['long'])
    })

    it('drops expired entries before evicting live ones', () => {
      jest.useFakeTimers({ now: 0 })
      const cache = createCache<number>('test.ttl.evict', { maxEntries: 2, ttlMs: (value) => value })
      cache.set('live', 1000)
      cache.set('dying', 10)
      jest.setSystemTime(11)
      cache.set('new', 1000)
      expect(cache.keys()).toEqual(['live', 'new'])
    })
  })

  it('shares entries between two caches of one name, not across names', () => {
    const one = createCache<number>('test.same')
    const two = createCache<number>('test.same')
    const other = createCache<number>('test.other')
    one.set('k', 1)
    expect(two.get('k')).toBe(1)
    expect(other.get('k')).toBeUndefined()
  })
})
