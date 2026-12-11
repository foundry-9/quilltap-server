// errors.ts is core, like this file (architecture/layers.json); the ESLint layer rule cannot re-include
// a file inside the data layer's `lib/api/contract/**` directory rule (#554). The layering test holds it.
// eslint-disable-next-line no-restricted-imports
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * Safely parse a JSON response, handling cases where the server returns HTML error pages
 */
export async function safeJsonParse<T = unknown>(response: Response): Promise<T> {
  const text = await response.text()

  try {
    return JSON.parse(text) as T
  } catch {
    // If parsing fails, the server likely returned HTML (error page)
    if (text.startsWith('<!DOCTYPE') || text.startsWith('<html')) {
      throw new Error(`Server error (${response.status}): Unexpected HTML response`)
    }
    throw new Error(`Failed to parse response: ${text.substring(0, 100)}`)
  }
}

/**
 * Fetch JSON with safe error handling
 * Properly handles cases where the server returns HTML error pages
 */
export async function fetchJson<T = unknown>(
  url: string,
  options?: RequestInit
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  try {
    const response = await fetch(url, options)
    const data = await safeJsonParse<T>(response)

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: errorSentence(data) || `Request failed with status ${response.status}`,
      }
    }

    return { ok: true, status: response.status, data }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: getErrorMessage(error, 'Network error'),
    }
  }
}
