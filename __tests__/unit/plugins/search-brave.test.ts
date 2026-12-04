/**
 * Unit Tests for Brave Web Search Provider Plugin
 * Tests plugins/dist/qtap-plugin-search-brave/index.ts
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals'
import { plugin } from '@/plugins/dist/qtap-plugin-search-brave/index'

// Mock fetch globally
const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>
global.fetch = mockFetch

const okResponse = (body: unknown) =>
  ({ ok: true, json: async () => body }) as Response

const errorResponse = (status: number, statusText: string, body: unknown) =>
  ({
    ok: false,
    status,
    statusText,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }) as Response

const requestedUrl = () => new URL(mockFetch.mock.calls[0][0] as string)

describe('Brave Search Provider Plugin', () => {
  describe('metadata and config', () => {
    it('identifies itself as BRAVE', () => {
      expect(plugin.metadata.providerName).toBe('BRAVE')
      expect(plugin.metadata.displayName).toBe('Brave Web Search')
      expect(plugin.metadata.abbreviation).toBe('BRV')
      expect(plugin.metadata.colors).toEqual({
        bg: expect.any(String),
        text: expect.any(String),
        icon: expect.any(String),
      })
    })

    it('requires an API key and no base URL', () => {
      expect(plugin.config.requiresApiKey).toBe(true)
      expect(plugin.config.apiKeyLabel).toBe('Brave Search API Key')
      expect(plugin.config.requiresBaseUrl).toBe(false)
    })

    it('agrees with its manifest', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const manifest = require('@/plugins/dist/qtap-plugin-search-brave/manifest.json')
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pkg = require('@/plugins/dist/qtap-plugin-search-brave/package.json')
      expect(manifest.version).toBe(pkg.version)
      expect(manifest.searchProviderConfig.providerName).toBe(plugin.metadata.providerName)
      expect(manifest.searchProviderConfig.displayName).toBe(plugin.metadata.displayName)
      expect(manifest.searchProviderConfig.apiKeyLabel).toBe(plugin.config.apiKeyLabel)
    })
  })

  describe('executeSearch', () => {
    beforeEach(() => {
      mockFetch.mockReset()
    })

    it('sends a GET with the subscription token and plain-text web-only parameters', async () => {
      mockFetch.mockResolvedValueOnce(okResponse({ web: { results: [] } }))

      await plugin.executeSearch('quill & ink?', 5, 'test-api-key')

      const url = requestedUrl()
      expect(`${url.origin}${url.pathname}`).toBe('https://api.search.brave.com/res/v1/web/search')
      expect(url.searchParams.get('q')).toBe('quill & ink?')
      expect(url.searchParams.get('count')).toBe('5')
      expect(url.searchParams.get('text_decorations')).toBe('false')
      expect(url.searchParams.get('result_filter')).toBe('web')
      expect(mockFetch.mock.calls[0][1]).toEqual(
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'X-Subscription-Token': 'test-api-key',
            Accept: 'application/json',
          }),
        })
      )
    })

    it('clamps count to the range Brave accepts', async () => {
      mockFetch.mockResolvedValue(okResponse({ web: { results: [] } }))

      await plugin.executeSearch('test', 50, 'key')
      expect(requestedUrl().searchParams.get('count')).toBe('20')

      mockFetch.mockClear()
      await plugin.executeSearch('test', 0, 'key')
      expect(requestedUrl().searchParams.get('count')).toBe('1')
    })

    it('maps web results to the standard shape', async () => {
      mockFetch.mockResolvedValueOnce(
        okResponse({
          web: {
            results: [
              {
                title: 'First Result',
                url: 'https://example.com/1',
                description: 'First snippet',
                page_age: '2024-03-15T00:00:00',
                age: 'March 15, 2024',
              },
              { title: 'Second Result', url: 'https://example.com/2' },
            ],
          },
        })
      )

      const result = await plugin.executeSearch('test query', 5, 'test-api-key')

      expect(result.success).toBe(true)
      expect(result.query).toBe('test query')
      expect(result.totalFound).toBe(2)
      expect(result.results).toEqual([
        {
          title: 'First Result',
          url: 'https://example.com/1',
          snippet: 'First snippet',
          publishedDate: '2024-03-15T00:00:00',
        },
        {
          title: 'Second Result',
          url: 'https://example.com/2',
          snippet: '',
          publishedDate: undefined,
        },
      ])
    })

    it('returns no more results than asked for', async () => {
      mockFetch.mockResolvedValueOnce(
        okResponse({
          web: {
            results: [1, 2, 3].map((n) => ({ title: `R${n}`, url: `https://example.com/${n}`, description: 's' })),
          },
        })
      )

      const result = await plugin.executeSearch('test', 2, 'key')

      expect(result.results).toHaveLength(2)
      expect(result.totalFound).toBe(2)
    })

    it('treats a response with no web block as zero results', async () => {
      mockFetch.mockResolvedValueOnce(okResponse({ type: 'search' }))

      const result = await plugin.executeSearch('obscure query', 5, 'test-api-key')

      expect(result.success).toBe(true)
      expect(result.results).toEqual([])
      expect(result.totalFound).toBe(0)
    })

    it('reports an invalid key on 422 SUBSCRIPTION_TOKEN_INVALID', async () => {
      mockFetch.mockResolvedValueOnce(
        errorResponse(422, 'Unprocessable Entity', {
          type: 'ErrorResponse',
          error: { code: 'SUBSCRIPTION_TOKEN_INVALID', status: 422, detail: 'The provided API key is invalid.' },
        })
      )

      const result = await plugin.executeSearch('test', 5, 'bad-key')

      expect(result.success).toBe(false)
      expect(result.error).toContain('Invalid Brave Search API key')
      expect(result.totalFound).toBe(0)
      expect(result.query).toBe('test')
    })

    it.each([401, 403])('reports an invalid key on %i', async (status) => {
      mockFetch.mockResolvedValueOnce(errorResponse(status, 'Denied', 'nope'))

      const result = await plugin.executeSearch('test', 5, 'bad-key')

      expect(result.success).toBe(false)
      expect(result.error).toContain('Invalid Brave Search API key')
    })

    it('reports a missing plan on SUBSCRIPTION_NOT_FOUND', async () => {
      mockFetch.mockResolvedValueOnce(
        errorResponse(404, 'Not Found', { error: { code: 'SUBSCRIPTION_NOT_FOUND', status: 404 } })
      )

      const result = await plugin.executeSearch('test', 5, 'key')

      expect(result.success).toBe(false)
      expect(result.error).toContain('No Brave Search API plan')
    })

    it('tells a rate limit from an exhausted quota on 429', async () => {
      mockFetch.mockResolvedValueOnce(
        errorResponse(429, 'Too Many Requests', { error: { code: 'RATE_LIMITED', status: 429 } })
      )
      const rateLimited = await plugin.executeSearch('test', 5, 'key')
      expect(rateLimited.success).toBe(false)
      expect(rateLimited.error).toContain('rate limit exceeded')

      mockFetch.mockResolvedValueOnce(
        errorResponse(429, 'Too Many Requests', { error: { code: 'QUOTA_LIMITED', status: 429 } })
      )
      const quotaLimited = await plugin.executeSearch('test', 5, 'key')
      expect(quotaLimited.success).toBe(false)
      expect(quotaLimited.error).toContain('quota exceeded')
    })

    it('reports other failures with the status, including a non-JSON body', async () => {
      mockFetch.mockResolvedValueOnce(errorResponse(500, 'Internal Server Error', 'Something went wrong'))

      const result = await plugin.executeSearch('test', 5, 'test-api-key')

      expect(result.success).toBe(false)
      expect(result.error).toContain('500')
      expect(result.error).toContain('Internal Server Error')
      expect(result.error).toContain('Something went wrong')
    })

    it('returns the error message on a network error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Failed to fetch'))

      const result = await plugin.executeSearch('test', 5, 'test-api-key')

      expect(result.success).toBe(false)
      expect(result.error).toBe('Failed to fetch')
      expect(result.totalFound).toBe(0)
      expect(result.query).toBe('test')
    })
  })

  describe('formatResults', () => {
    it('returns the no-results message for an empty array', () => {
      expect(plugin.formatResults([])).toBe('No search results found.')
    })

    it('formats numbered results with title, URL and summary', () => {
      const formatted = plugin.formatResults([
        { title: 'First', url: 'https://first.com', snippet: 'First snippet' },
        { title: 'Second', url: 'https://second.com', snippet: 'Second snippet' },
      ])

      expect(formatted).toContain('Found 2 search results:')
      expect(formatted).toContain('[Result 1]')
      expect(formatted).toContain('[Result 2]')
      expect(formatted).toContain('Title: First')
      expect(formatted).toContain('URL: https://second.com')
      expect(formatted).toContain('Summary: Second snippet')
      expect(formatted).not.toContain('Published:')
    })

    it('includes a published date only when it parses', () => {
      const dated = plugin.formatResults([
        { title: 'Dated', url: 'https://example.com/d', snippet: 's', publishedDate: '2024-06-15T00:00:00' },
      ])
      expect(dated).toContain('Published:')

      const unparseable = plugin.formatResults([
        { title: 'Odd', url: 'https://example.com/o', snippet: 's', publishedDate: '2 days ago' },
      ])
      expect(unparseable).not.toContain('Published:')
      expect(unparseable).not.toContain('Invalid Date')
    })
  })

  describe('validateApiKey', () => {
    beforeEach(() => {
      mockFetch.mockReset()
    })

    it('returns true when the API accepts the key, asking for one result', async () => {
      mockFetch.mockResolvedValueOnce(okResponse({ web: { results: [] } }))

      await expect(plugin.validateApiKey!('valid-api-key')).resolves.toBe(true)

      expect(requestedUrl().searchParams.get('count')).toBe('1')
      expect(mockFetch.mock.calls[0][1]).toEqual(
        expect.objectContaining({
          headers: expect.objectContaining({ 'X-Subscription-Token': 'valid-api-key' }),
        })
      )
    })

    it('returns false when the API rejects the key', async () => {
      mockFetch.mockResolvedValueOnce(errorResponse(422, 'Unprocessable Entity', {}))

      await expect(plugin.validateApiKey!('invalid-api-key')).resolves.toBe(false)
    })

    it('returns false on a network error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network failure'))

      await expect(plugin.validateApiKey!('some-api-key')).resolves.toBe(false)
    })
  })
})
