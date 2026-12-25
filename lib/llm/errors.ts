import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
import { getErrorMessage } from '@/lib/error-utils';

// LLM Provider Error Handling
// Phase 0.7: Multi-Provider Support

export class LLMProviderError extends Error {
  constructor(
    public provider: string,
    message: string,
    public originalError?: unknown
  ) {
    super(message)
    this.name = 'LLMProviderError'
  }
}

/**
 * Token limit exceeded error
 * Thrown when the prompt is too long for the model's context window
 */
export class TokenLimitError extends LLMProviderError {
  constructor(
    provider: string,
    public requestedTokens?: number,
    public maxTokens?: number,
    message?: string
  ) {
    const defaultMessage = requestedTokens && maxTokens
      ? `Prompt too long: ${requestedTokens.toLocaleString()} tokens exceeds ${maxTokens.toLocaleString()} maximum`
      : 'Prompt exceeds maximum token limit'
    super(provider, message || defaultMessage)
    this.name = 'TokenLimitError'
  }
}

/**
 * Content limit types for categorizing different limit errors
 */
export type ContentLimitType = 'token' | 'pdf_pages' | 'image_size' | 'file_size' | 'unknown'

/**
 * Content limit exceeded error
 * Thrown when content exceeds provider limits (tokens, PDF pages, image size, etc.)
 */
export class ContentLimitError extends LLMProviderError {
  constructor(
    provider: string,
    public limitType: ContentLimitType,
    public limitValue?: number,
    public maxValue?: number,
    message?: string
  ) {
    const defaultMessage = ContentLimitError.buildDefaultMessage(limitType, limitValue, maxValue)
    super(provider, message || defaultMessage)
    this.name = 'ContentLimitError'
  }

  private static buildDefaultMessage(
    limitType: ContentLimitType,
    limitValue?: number,
    maxValue?: number
  ): string {
    const limitDescriptions: Record<ContentLimitType, string> = {
      token: 'token limit',
      pdf_pages: 'PDF page limit',
      image_size: 'image size limit',
      file_size: 'file size limit',
      unknown: 'content limit',
    }

    const description = limitDescriptions[limitType]
    if (limitValue && maxValue) {
      return `Content exceeds ${description}: ${limitValue.toLocaleString()} > ${maxValue.toLocaleString()} maximum`
    }
    if (maxValue) {
      return `Content exceeds ${description}: maximum is ${maxValue.toLocaleString()}`
    }
    return `Content exceeds ${description}`
  }
}

/**
 * How a rate limit reads when the error carries no status, code or type: a
 * plugin's `<Provider> API error: 429 …`, an SDK's `429 …`, a JSON body, or the
 * words themselves. A bare 429 anywhere else may be a number of tokens.
 */
const RATE_LIMIT_MESSAGE_PATTERNS = [
  /^\s*429\b/,
  /\berror:?\s*\(?429\b/i,
  /"(?:code|status)"\s*:\s*429\b/,
  /rate[\s_-]?limit/i,
  /too many requests/i,
  /\bRESOURCE_EXHAUSTED\b/,
]

/** The `code` or `type` a provider's error has for a rate limit: the plugin contract's, OpenAI's, Anthropic's. */
const RATE_LIMIT_KINDS: ReadonlySet<unknown> = new Set([
  PLUGIN_ERROR_CODES.RATE_LIMIT,
  'rate_limit_exceeded',
  'rate_limit_error',
])

const PLUGIN_CODES: ReadonlySet<unknown> = new Set(Object.values(PLUGIN_ERROR_CODES))

/**
 * Did the provider say "too often"? A limit on tokens per minute is a rate
 * limit like any other: the request may be of an ordinary size, and another
 * model or a later try can answer it. So the kind and the status are read
 * first, and the wording (which names tokens and limits, as an over-long
 * prompt's does) only for an error that carries neither.
 */
export function isRateLimitError(error: unknown): boolean {
  if (error instanceof TokenLimitError || error instanceof ContentLimitError) return false
  if (error && typeof error === 'object') {
    const { status, code, type } = error as { status?: unknown; code?: unknown; type?: unknown }
    if (RATE_LIMIT_KINDS.has(code) || RATE_LIMIT_KINDS.has(type)) return true
    if (typeof status === 'number') return status === 429
  }
  const message = getErrorMessage(error)
  return RATE_LIMIT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))
}

/** Has the error said what it is, so that its wording must not be read for a size limit? */
function saysAnotherKind(error: unknown): boolean {
  return isRateLimitError(error)
    || (!!error && typeof error === 'object' && PLUGIN_CODES.has((error as { code?: unknown }).code))
}

/**
 * Patterns that indicate a token limit error across different providers
 */
const TOKEN_LIMIT_ERROR_PATTERNS = [
  // OpenAI patterns
  /context_length_exceeded/i,
  /maximum context length/i,
  /tokens.*exceeds?.*maximum/i,
  /request too large/i,

  // Anthropic patterns
  /prompt is too long/i,
  /maximum.*tokens/i,
  /request would exceed/i,

  // Google patterns
  /request payload size exceeds/i,
  /input too long/i,

  // Generic patterns
  /context.*length.*exceeded/i,
  /token.*limit/i,
  /input.*too.*long/i,
]

/**
 * Check if an error is a token limit error
 * @param error The error to check
 * @returns True if the error is related to token limits
 */
export function isTokenLimitError(error: unknown): boolean {
  if (error instanceof TokenLimitError) {
    return true
  }
  if (saysAnotherKind(error)) return false

  const message = getErrorMessage(error)
  return TOKEN_LIMIT_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

/**
 * Parse token counts from an error message
 * @param error The error to parse
 * @returns Object with requestedTokens and maxTokens if found
 */
export function parseTokenLimitError(error: unknown): {
  requestedTokens?: number
  maxTokens?: number
} {
  const message = getErrorMessage(error)

  // Match patterns like "210311 tokens > 200000 maximum"
  const tokensPattern = /(\d+)\s*tokens?\s*[>]\s*(\d+)\s*maximum/i
  const tokensMatch = message.match(tokensPattern)
  if (tokensMatch) {
    return {
      requestedTokens: parseInt(tokensMatch[1], 10),
      maxTokens: parseInt(tokensMatch[2], 10),
    }
  }

  // Match patterns like "maximum context length is 200000 tokens"
  const maxPattern = /maximum.*?(\d+)\s*tokens/i
  const maxMatch = message.match(maxPattern)
  if (maxMatch) {
    return { maxTokens: parseInt(maxMatch[1], 10) }
  }

  return {}
}

/**
 * Patterns that indicate content limit errors (PDF pages, image size, etc.)
 */
const CONTENT_LIMIT_ERROR_PATTERNS: Array<{ pattern: RegExp; type: ContentLimitType }> = [
  // PDF page limits
  { pattern: /maximum of (\d+) PDF pages?/i, type: 'pdf_pages' },
  { pattern: /PDF.*?(\d+).*?pages?.*?maximum/i, type: 'pdf_pages' },
  { pattern: /too many PDF pages/i, type: 'pdf_pages' },

  // Image size limits
  { pattern: /image.*?too large/i, type: 'image_size' },
  { pattern: /image.*?exceeds?.*?maximum/i, type: 'image_size' },
  { pattern: /maximum image (size|dimensions)/i, type: 'image_size' },

  // File size limits
  { pattern: /file.*?too large/i, type: 'file_size' },
  { pattern: /file.*?exceeds?.*?maximum/i, type: 'file_size' },
  { pattern: /maximum file size/i, type: 'file_size' },

  // Generic content limits
  { pattern: /content.*?too (large|long)/i, type: 'unknown' },
  { pattern: /exceeds?.*?maximum.*?(size|length|limit)/i, type: 'unknown' },
]

/**
 * Check if an error is a content limit error (PDF pages, image size, etc.)
 * @param error The error to check
 * @returns True if the error is related to content limits
 */
export function isContentLimitError(error: unknown): boolean {
  if (error instanceof ContentLimitError) {
    return true
  }
  if (saysAnotherKind(error)) return false

  const message = getErrorMessage(error)
  return CONTENT_LIMIT_ERROR_PATTERNS.some(({ pattern }) => pattern.test(message))
}

/**
 * Parse content limit details from an error message
 * @param error The error to parse
 * @returns Object with limit type and values if found
 */
export function parseContentLimitError(error: unknown): {
  type: ContentLimitType
  maxValue?: number
  description?: string
} {
  const message = getErrorMessage(error)

  // Check PDF page limit patterns
  const pdfMaxPattern = /maximum of (\d+) PDF pages?/i
  const pdfMatch = message.match(pdfMaxPattern)
  if (pdfMatch) {
    return {
      type: 'pdf_pages',
      maxValue: parseInt(pdfMatch[1], 10),
      description: `PDF documents cannot exceed ${pdfMatch[1]} pages`,
    }
  }

  // Check for other patterns
  for (const { pattern, type } of CONTENT_LIMIT_ERROR_PATTERNS) {
    if (pattern.test(message)) {
      return { type, description: message }
    }
  }

  return { type: 'unknown' }
}

/**
 * Patterns that indicate the model does not support tool/function calling
 */
const TOOL_UNSUPPORTED_ERROR_PATTERNS = [
  /tool use with function calling is unsupported/i,
  /function.?calling is not supported/i,
  /does not support function.?calling/i,
  /does not support tools/i,
  /tool_use.*not.*supported/i,
  /tools are not supported/i,
]

/**
 * Check if an error indicates the model does not support tool/function calling
 * @param error The error to check
 * @returns True if the error is about unsupported tool calling
 */
export function isToolUnsupportedError(error: unknown): boolean {
  const message = getErrorMessage(error)
  return TOOL_UNSUPPORTED_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

/**
 * Check if an error is recoverable (token limit OR content limit)
 * This is the main function to use when deciding whether to attempt recovery
 * @param error The error to check
 * @returns True if the error can potentially be recovered from with a simplified message
 */
export function isRecoverableRequestError(error: unknown): boolean {
  return isTokenLimitError(error) || isContentLimitError(error)
}
