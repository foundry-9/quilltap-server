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
 * A route has no API key to send: it names none, or the one it names is gone
 * or switched off. Nothing was sent, and another route may have its key, so a
 * fallback chain goes on. The message holds the key's label, which the person
 * chose, so no pattern may read it for what a provider said.
 */
export class NoUsableKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NoUsableKeyError'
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

/** The `code` or `type` a provider's error has when the account has run out: OpenAI's, Anthropic's. */
const USAGE_LIMIT_KINDS: ReadonlySet<unknown> = new Set([
  'insufficient_quota',
  'billing_hard_limit_reached',
  'billing_error',
])

/**
 * How a spent account reads. Several providers send it as a plain 400
 * (Anthropic: "You have reached your specified API usage limits", "Your credit
 * balance is too low"), so the words are read whatever the status is.
 */
const USAGE_LIMIT_MESSAGE_PATTERNS = [
  /\b(?:reached|exceeded|hit)\b.{0,60}\b(?:usage|spend(?:ing)?|billing)[\s_-](?:hard[\s_-])?limits?\b/i,
  /\bcredit balance is too low\b/i,
  /\binsufficient[\s_-](?:quota|credits?|balance|funds)\b/i,
  /\bexceeded your current quota\b/i,
  /\bbilling_hard_limit_reached\b/,
  /\bbilling_error\b/,
  /^\s*402\b/,
  /\berror:?\s*\(?402\b/i,
  /"(?:code|status)"\s*:\s*402\b/,
]

/**
 * Did the provider say the account has run out — a spend limit reached, or no
 * credit left? The request itself was sound, so another provider can answer
 * it, though the HTTP status is often one that means a malformed request.
 */
export function isUsageLimitError(error: unknown): boolean {
  if (error instanceof TokenLimitError || error instanceof ContentLimitError) return false
  if (error && typeof error === 'object') {
    const { status, code, type } = error as { status?: unknown; code?: unknown; type?: unknown }
    if (status === 402 || USAGE_LIMIT_KINDS.has(code) || USAGE_LIMIT_KINDS.has(type)) return true
  }
  const message = getErrorMessage(error)
  return USAGE_LIMIT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))
}

/** Has the error said what it is, so that its wording must not be read for a size limit? */
function saysAnotherKind(error: unknown): boolean {
  return error instanceof NoUsableKeyError
    || isRateLimitError(error)
    || isUsageLimitError(error)
    || (!!error && typeof error === 'object' && PLUGIN_CODES.has((error as { code?: unknown }).code))
}

/**
 * Patterns that indicate a token limit error across different providers.
 * Exported for the test that holds the OpenRouter plugin's own list to this one
 * (`openrouter-text-provider.test.ts`): a pattern added here needs a wording there.
 */
export const TOKEN_LIMIT_ERROR_PATTERNS: readonly RegExp[] = [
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
 * Patterns that indicate content limit errors (PDF pages, image size, etc.).
 * Exported for the same test as {@link TOKEN_LIMIT_ERROR_PATTERNS}.
 */
export const CONTENT_LIMIT_ERROR_PATTERNS: ReadonlyArray<{ pattern: RegExp; type: ContentLimitType }> = [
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
  if (error instanceof NoUsableKeyError) return false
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
