/**
 * @jest-environment node
 *
 * The web-search provider skeleton in `@quilltap/plugin-sdk/runtime`
 * (refactor-4-17-first-party-plugins.md §5.8): `formatSearchResults` and its
 * date rule (#486), and `defineSearchProvider`'s search, error envelope, key
 * check and budgets. Brave and Serper are built on it; their own tests cover
 * their requests and parsing.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { SearchResult } from '@quilltap/plugin-sdk'
import {
  callBudgetMs,
  defineSearchProvider,
  formatSearchResults,
  type SearchProviderSpec,
} from '@quilltap/plugin-sdk/runtime'
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing'
import { plugin as serperPlugin } from '@/plugins/dist/qtap-plugin-search-serper/index'
import { plugin as bravePlugin } from '@/plugins/dist/qtap-plugin-search-brave/index'

const result = (publishedDate?: string): SearchResult => ({
  title: 'A lighthouse',
  url: 'https://example.com/lighthouse',
  snippet: 'Keepers and lamps',
  ...(publishedDate === undefined ? {} : { publishedDate }),
})

describe('formatSearchResults', () => {
  it('says so when there are no results', () => {
    expect(formatSearchResults([])).toBe('No search results found.')
  })

  it('numbers each result with its title, URL and summary', () => {
    expect(formatSearchResults([result(), { ...result(), title: 'Another' }])).toBe(
      [
        'Found 2 search results:',
        '',
        '[Result 1]',
        'Title: A lighthouse',
        'URL: https://example.com/lighthouse',
        'Summary: Keepers and lamps',
        '',
        '[Result 2]',
        'Title: Another',
        'URL: https://example.com/lighthouse',
        'Summary: Keepers and lamps',
      ].join('\n'),
    )
  })

  describe('the date rule', () => {
    it('prints a date that parses as a locale date', () => {
      expect(formatSearchResults([result('2024-06-15T12:00:00Z')])).toContain(
        `[Result 1] (Published: ${new Date('2024-06-15T12:00:00Z').toLocaleDateString()})`,
      )
    })

    it('prints any other text as given, never "Invalid Date" (#486)', () => {
      for (const text of ['2 days ago', '3 hours ago', 'last spring']) {
        const formatted = formatSearchResults([result(text)])
        expect(formatted).toContain(`[Result 1] (Published: ${text})`)
        expect(formatted).not.toContain('Invalid Date')
      }
    })

    it('prints no label for a missing, empty or blank date', () => {
      for (const date of [undefined, '', '   ']) {
        expect(formatSearchResults([result(date)])).not.toContain('Published:')
      }
    })

    it('is the rule both bundled search plugins use', () => {
      const relative = [result('2 days ago')]
      expect(serperPlugin.formatResults(relative)).toBe(formatSearchResults(relative))
      expect(bravePlugin.formatResults(relative)).toBe(formatSearchResults(relative))
      expect(serperPlugin.formatResults(relative)).toContain('(Published: 2 days ago)')
    })
  })
})

describe('defineSearchProvider', () => {
  const mockFetch = jest.fn<typeof fetch>()
  let originalFetch: typeof fetch
  let host: TestHost

  beforeEach(() => {
    originalFetch = global.fetch
    global.fetch = mockFetch as unknown as typeof fetch
    mockFetch.mockReset()
    host = createTestHost({ appVersion: '9.8.7' })
  })

  afterEach(() => {
    global.fetch = originalFetch
    host.withdraw()
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const spec = (overrides: Partial<SearchProviderSpec> = {}): SearchProviderSpec => ({
    pluginName: 'qtap-plugin-search-sample',
    apiName: 'Sample API',
    metadata: { providerName: 'SAMPLE', displayName: 'Sample Search', description: 'A sample', abbreviation: 'SMP' },
    config: { requiresApiKey: true, apiKeyLabel: 'Sample Key', requiresBaseUrl: false },
    request: (query, maxResults, apiKey) => ({
      url: `https://search.example/?q=${encodeURIComponent(query)}&n=${maxResults}`,
      method: 'GET',
      headers: { 'X-Key': apiKey },
    }),
    parse: (json, maxResults) =>
      ((json as { hits: SearchResult[] }).hits ?? []).slice(0, maxResults),
    statusMessages: { 401: 'Bad key.', 429: 'Slow down.' },
    ...overrides,
  })

  /**
   * Fake timers, with `AbortSignal.timeout` on the fake clock (Node's own
   * timeout signal is not), and a fetch that never answers until its signal
   * fires.
   */
  function hangOnTheFakeClock(): void {
    jest.useFakeTimers()
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return controller.signal
    })
    mockFetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        }),
    )
  }

  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response
  const refused = (status: number, statusText: string, body: string) =>
    ({ ok: false, status, statusText, text: async () => body }) as Response

  it('builds a complete search provider', () => {
    const icon = { viewBox: '0 0 24 24', paths: [{ d: 'M0 0h24v24H0z' }] }
    const plugin = defineSearchProvider(spec({ icon }))
    expect(plugin.metadata.providerName).toBe('SAMPLE')
    expect(plugin.config.apiKeyLabel).toBe('Sample Key')
    expect(plugin.icon).toBe(icon)
    expect(plugin.formatResults).toBe(formatSearchResults)
    expect(typeof plugin.executeSearch).toBe('function')
    expect(typeof plugin.validateApiKey).toBe('function')
    expect('icon' in defineSearchProvider(spec())).toBe(false)
  })

  describe('executeSearch', () => {
    it('sends the request with the Quilltap User-Agent and the parsed results come back', async () => {
      const hits = [result(), { ...result(), title: 'Two' }, { ...result(), title: 'Three' }]
      mockFetch.mockResolvedValueOnce(ok({ hits }))

      const output = await defineSearchProvider(spec()).executeSearch('tall lamps', 2, 'secret')

      expect(output).toEqual({ success: true, results: hits.slice(0, 2), totalFound: 2, query: 'tall lamps' })
      const [url, init] = mockFetch.mock.calls[0]
      expect(url).toBe('https://search.example/?q=tall%20lamps&n=2')
      expect(init).toEqual(
        expect.objectContaining({
          method: 'GET',
          headers: { 'X-Key': 'secret', 'User-Agent': 'Quilltap/9.8.7' },
          signal: expect.any(AbortSignal),
        }),
      )
      expect(init).not.toHaveProperty('body')
    })

    it('keeps a User-Agent the request sets and sends a POST body', async () => {
      mockFetch.mockResolvedValueOnce(ok({ hits: [] }))
      const plugin = defineSearchProvider(
        spec({
          request: (query) => ({
            url: 'https://search.example/',
            method: 'POST',
            headers: { 'user-agent': 'Custom/1' },
            body: JSON.stringify({ q: query }),
          }),
        }),
      )

      await plugin.executeSearch('q', 1, 'k')

      const init = mockFetch.mock.calls[0][1]!
      expect(init.headers).toEqual({ 'user-agent': 'Custom/1' })
      expect(init.body).toBe('{"q":"q"}')
      expect(init.method).toBe('POST')
    })

    it('uses the search budget', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout')
      mockFetch.mockResolvedValueOnce(ok({ hits: [] }))
      await defineSearchProvider(spec()).executeSearch('q', 1, 'k')
      expect(timeout).toHaveBeenCalledWith(callBudgetMs('search'))
    })

    describe('the error envelope', () => {
      it('gives the status message for a refusal it lists', async () => {
        mockFetch.mockResolvedValueOnce(refused(401, 'Unauthorized', 'nope'))
        await expect(defineSearchProvider(spec()).executeSearch('q', 3, 'k')).resolves.toEqual({
          success: false,
          error: 'Bad key.',
          totalFound: 0,
          query: 'q',
        })
      })

      it('asks errorMessage first, and falls through when it has nothing to say', async () => {
        const errorMessage = jest.fn((status: number, body: string) =>
          body.includes('QUOTA') ? `Quota spent (${status}).` : undefined,
        )
        const plugin = defineSearchProvider(spec({ errorMessage }))

        mockFetch.mockResolvedValueOnce(refused(429, 'Too Many Requests', '{"code":"QUOTA"}'))
        expect((await plugin.executeSearch('q', 3, 'k')).error).toBe('Quota spent (429).')

        mockFetch.mockResolvedValueOnce(refused(429, 'Too Many Requests', '{"code":"RATE"}'))
        expect((await plugin.executeSearch('q', 3, 'k')).error).toBe('Slow down.')
        expect(errorMessage).toHaveBeenLastCalledWith(429, '{"code":"RATE"}')
      })

      it('names the API, the status and the body for anything else', async () => {
        mockFetch.mockResolvedValueOnce(refused(500, 'Internal Server Error', 'boiler burst'))
        expect((await defineSearchProvider(spec()).executeSearch('q', 3, 'k')).error).toBe(
          'Sample API error: 500 Internal Server Error - boiler burst',
        )
      })

      it('gives the error’s message for a network failure', async () => {
        mockFetch.mockRejectedValueOnce(new Error('Failed to fetch'))
        await expect(defineSearchProvider(spec()).executeSearch('q', 3, 'k')).resolves.toEqual({
          success: false,
          error: 'Failed to fetch',
          totalFound: 0,
          query: 'q',
        })
      })

      it('names the API for a failure that is not an Error', async () => {
        mockFetch.mockRejectedValueOnce('a string')
        expect((await defineSearchProvider(spec()).executeSearch('q', 3, 'k')).error).toBe(
          'Unknown error during Sample API search',
        )
      })

      it('settles at the search budget when the API never answers', async () => {
        hangOnTheFakeClock()
        let output: Awaited<ReturnType<ReturnType<typeof defineSearchProvider>['executeSearch']>> | undefined
        const done = defineSearchProvider(spec())
          .executeSearch('q', 3, 'k')
          .then((o) => {
            output = o
          })
        await jest.advanceTimersByTimeAsync(callBudgetMs('search') - 1)
        expect(output).toBeUndefined()
        await jest.advanceTimersByTimeAsync(1)
        await done
        expect(output).toEqual({ success: false, error: 'The operation timed out.', totalFound: 0, query: 'q' })
      })
    })
  })

  describe('validateApiKey', () => {
    it('sends a one-result search with the key-check budget', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout')
      mockFetch.mockResolvedValueOnce(ok({ hits: [] }))

      await expect(defineSearchProvider(spec()).validateApiKey!('good')).resolves.toBe(true)

      expect(mockFetch.mock.calls[0][0]).toBe('https://search.example/?q=test&n=1')
      expect(mockFetch.mock.calls[0][1]!.headers).toEqual(expect.objectContaining({ 'X-Key': 'good' }))
      expect(timeout).toHaveBeenCalledWith(callBudgetMs('keyCheck'))
    })

    it('answers false on a refusal and on a network failure, without throwing', async () => {
      const plugin = defineSearchProvider(spec())
      mockFetch.mockResolvedValueOnce(refused(401, 'Unauthorized', ''))
      await expect(plugin.validateApiKey!('bad')).resolves.toBe(false)
      mockFetch.mockRejectedValueOnce(new Error('offline'))
      await expect(plugin.validateApiKey!('bad')).resolves.toBe(false)
    })

    it('settles at the key-check budget when the API never answers', async () => {
      hangOnTheFakeClock()
      let valid: boolean | undefined
      const done = defineSearchProvider(spec())
        .validateApiKey!('k')
        .then((v) => {
          valid = v
        })
      await jest.advanceTimersByTimeAsync(callBudgetMs('keyCheck') - 1)
      expect(valid).toBeUndefined()
      await jest.advanceTimersByTimeAsync(1)
      await done
      expect(valid).toBe(false)
    })
  })

  it('logs through the host', async () => {
    mockFetch.mockResolvedValueOnce(ok({ hits: [result()] }))
    await defineSearchProvider(spec()).executeSearch('q', 3, 'k')
    expect(host.log.map((line) => line.plugin)).toContain('qtap-plugin-search-sample')
  })

  // refactor-4-17-plugin-contract.md §6 item 15 (from Phase 13): the host
  // hands a search plugin its base URL; the skeleton passes it on.
  describe('the base URL the host passes', () => {
    const request = jest.fn((query: string, maxResults: number, apiKey: string, baseUrl?: string) => ({
      url: `${baseUrl ?? 'https://search.example'}/?q=${encodeURIComponent(query)}&n=${maxResults}`,
      method: 'GET' as const,
      headers: { 'X-Key': apiKey },
    }))

    beforeEach(() => {
      request.mockClear()
    })

    it('reaches request from executeSearch', async () => {
      mockFetch.mockResolvedValueOnce(ok({ hits: [] }))
      await defineSearchProvider(spec({ request })).executeSearch('lamps', 2, 'k', 'https://self-hosted.example')
      expect(request).toHaveBeenCalledWith('lamps', 2, 'k', 'https://self-hosted.example')
      expect(mockFetch.mock.calls[0][0]).toBe('https://self-hosted.example/?q=lamps&n=2')
    })

    it('reaches request from validateApiKey', async () => {
      mockFetch.mockResolvedValueOnce(ok({ hits: [] }))
      await expect(defineSearchProvider(spec({ request })).validateApiKey!('k', 'https://self-hosted.example')).resolves.toBe(true)
      expect(request).toHaveBeenCalledWith('test', 1, 'k', 'https://self-hosted.example')
      expect(mockFetch.mock.calls[0][0]).toBe('https://self-hosted.example/?q=test&n=1')
    })

    it('is undefined when the host gives none', async () => {
      mockFetch.mockResolvedValue(ok({ hits: [] }))
      const plugin = defineSearchProvider(spec({ request }))
      await plugin.executeSearch('q', 1, 'k')
      await plugin.validateApiKey!('k')
      expect(request.mock.calls.map((call) => call[3])).toEqual([undefined, undefined])
    })

    it('leaves a request written for SDK 1.0.0, with three parameters, working as before', async () => {
      mockFetch.mockResolvedValueOnce(ok({ hits: [result()] }))
      const output = await defineSearchProvider(spec()).executeSearch('tall lamps', 2, 'secret', 'https://ignored.example')
      expect(output.success).toBe(true)
      expect(mockFetch.mock.calls[0][0]).toBe('https://search.example/?q=tall%20lamps&n=2')
    })
  })
})
