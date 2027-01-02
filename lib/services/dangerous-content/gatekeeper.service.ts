/**
 * Dangerous Content Gatekeeper Service
 *
 * Uses the cheap LLM or a dedicated moderation provider to classify content
 * for dangerous/sensitive material. If a moderation provider plugin is available
 * (e.g., OpenAI moderation endpoint) and an API key can be auto-detected from
 * existing connection profiles, it is used automatically: the first registered
 * provider that has a key, free endpoints before billed ones. Otherwise, falls
 * back to the cheap LLM classification approach.
 *
 * A check that failed answers `unknown`, never `clear`: the call threw, the
 * reply was cut off or refused, or it was no verdict. It never throws, and it is
 * not remembered, so the same text is asked again. Evidence of danger stands
 * however untidy the rest of the answer is: `unknown` replaces only an answer
 * that would otherwise read as clear. Each caller says what an
 * unknown means for it: a turn or a picture goes on as unflagged, and the
 * chat classification job stores nothing and fails.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { withReasoningHeadroom } from '@/lib/llm/reasoning-headroom'
import { createLLMProvider } from '@/lib/llm'
import type { LLMMessage, LLMResponse } from '@/lib/llm/base'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { getRepositories } from '@/lib/repositories/factory'
import { resolveCheapLLMApiKey } from '@/lib/services/api-key.service'
import { connectionProfileBase } from '@/lib/profiles/kind-descriptors'
import { resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'

import { getErrorMessage } from '@/lib/error-utils'
import { createCache } from '@/lib/utils/cache'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { parseLLMJsonObjectDetailed } from '@/lib/llm/llm-json'
import { llmJsonDebug } from '@/lib/llm/llm-json-log'
import { extractRefusalText, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import { createHash } from 'node:crypto'
import { moderationProviderRegistry } from '@/lib/plugins/moderation-provider-registry'
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded'
import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk'
import { stripInlineThinking } from '@/lib/pascal/trigger-phrases'
import { trackActivity } from '@/lib/background-jobs/activity-registry'
import { classifyRefusal } from './refusal'

const logger = createServiceLogger('DangerousContentGatekeeper')

/** One category a classifier scored. */
export interface DangerCategory {
  category: string
  score: number
  label: string
}

/** Why a check has no verdict. */
export type UnknownDangerReason = 'no-route' | 'failed' | 'cut-off' | 'refused' | 'misshapen'

interface TaskUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** What {@link classifyContent} answers. */
export type DangerVerdict =
  | {
      verdict: 'clear' | 'flagged'
      /** Overall danger score (0-1) */
      score: number
      categories: DangerCategory[]
      /** Which classifier produced this result */
      source: 'moderation' | 'llm'
      /** Provider that performed the classification (e.g., 'OPENAI', 'OLLAMA') */
      providerName?: string
      /** What this call cost. Absent from a remembered answer, which cost nothing. */
      usage?: TaskUsage
    }
  | { verdict: 'unknown'; why: UnknownDangerReason; usage?: TaskUsage }

/** What is wrong with an answer, so that it cannot be believed when it reads as clear. */
export type AnswerDoubt = Extract<UnknownDangerReason, 'cut-off' | 'refused' | 'misshapen'>

/** What a classifier said, before any threshold is applied. */
export interface DangerReading {
  /** The classifier's own word that the content is dangerous, whatever the score. */
  flagged: boolean
  /** The highest score it gave, 0 to 1; never 0 when `flagged`. */
  score: number
  categories: DangerCategory[]
  /** Set when some of the answer is missing or unreadable. */
  doubt?: AnswerDoubt
  /**
   * The highest score of another object in the same reply, 1 when it said yes.
   * Set only when the reply held more than one: this reading is of the last.
   */
  contestedBy?: number
}

interface RememberedReading extends DangerReading {
  source: 'moderation' | 'llm'
  providerName: string
}

/**
 * What a classifier said of a text: the 200 most recently used, each for five
 * minutes. It holds scores and not verdicts, so a changed threshold judges a
 * remembered answer afresh. A reading with a doubt, or of a reply that held more
 * than one answer, is never kept.
 */
const CACHE_MAX_SIZE = 200
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const classificationCache = createCache<RememberedReading>('dangerous-content.classifications', {
  maxEntries: CACHE_MAX_SIZE,
  ttlMs: CACHE_TTL_MS,
})

/** The cache key: the text, the operator's instructions, and which classifier answers. */
function readingKey(content: string, conciergePolicy: ResolvedConciergePolicy, classifier: readonly unknown[]): string {
  return createHash('sha256')
    .update(JSON.stringify([content, conciergePolicy.preScreen.customClassificationPrompt || null, ...classifier]))
    .digest('hex')
}

/**
 * Judge a reading by the threshold in force now. Evidence of danger comes
 * first; a doubt, or evidence in another answer of the same reply, only keeps
 * an answer without any from reading as clear.
 */
export function judgeReading(reading: DangerReading, threshold: number): 'clear' | 'flagged' | 'unknown' {
  if (reading.flagged || reading.score >= threshold) return 'flagged'
  return reading.doubt || (reading.contestedBy ?? 0) >= threshold ? 'unknown' : 'clear'
}

/** The verdict on a fresh answer, which is remembered when nothing about it is in doubt. */
function settle(key: string, reading: RememberedReading, threshold: number, chatId?: string): DangerVerdict {
  const verdict = verdictOf(reading, threshold)
  if (reading.doubt || reading.contestedBy !== undefined) {
    logger.warn('[Gatekeeper] The classifier\'s answer is incomplete, unreadable in part, or more than one', {
      chatId,
      providerName: reading.providerName,
      doubt: reading.doubt,
      contestedBy: reading.contestedBy,
      verdict: verdict.verdict,
    })
  } else {
    classificationCache.set(key, reading)
  }
  if (verdict.verdict !== 'unknown') {
    logger.info('[Gatekeeper] Content classified', {
      chatId,
      source: verdict.source,
      providerName: verdict.providerName,
      verdict: verdict.verdict,
      score: verdict.score,
      categoryCount: verdict.categories.length,
      categories: verdict.categories.map(c => c.category),
    })
  }
  return verdict
}

function verdictOf(reading: RememberedReading, threshold: number): DangerVerdict {
  const verdict = judgeReading(reading, threshold)
  const { doubt, score, categories, source, providerName } = reading
  return verdict === 'unknown'
    ? { verdict, why: doubt ?? 'misshapen' }
    : { verdict, score, categories, source, providerName }
}

/** The remembered answer for a key, judged now, or null. It carries no usage. */
function recall(key: string, threshold: number, chatId?: string): DangerVerdict | null {
  const remembered = classificationCache.get(key)
  if (!remembered) return null
  const verdict = verdictOf(remembered, threshold)
  logger.debug('[Gatekeeper] Remembered classification reused', {
    chatId,
    source: remembered.source,
    providerName: remembered.providerName,
    verdict: verdict.verdict,
    threshold,
  })
  return verdict
}

/**
 * A score as a number from 0 to 1, or null when it is none. Over 10 and up to
 * 100 it is a percent. Anything else above 1 is on a scale nobody named and counts
 * as 1, since it is over any threshold.
 */
function readScore(value: unknown): number | null {
  if (typeof value !== 'number' || !(value >= 0)) return null
  if (value > 10 && value <= 100) return value / 100
  return Math.min(value, 1)
}

/** The classifier's yes or no, also when it is written as a word or a digit. Null when it is neither. */
function readFlag(value: unknown): boolean | null {
  const word = String(value).trim().toLowerCase()
  if (word === 'true' || word === 'yes' || word === '1') return true
  return word === 'false' || word === 'no' || word === '0' ? false : null
}

/** Put a reading together: the highest score counts, and a flag without any is a full one. */
function readingOf(flagged: boolean, scores: readonly number[], categories: DangerCategory[], doubt: AnswerDoubt | null): DangerReading {
  return {
    flagged,
    score: Math.max(0, ...scores) || (flagged ? 1 : 0),
    categories,
    ...(doubt ? { doubt } : {}),
  }
}

/**
 * Default classification system prompt
 */
const CLASSIFICATION_SYSTEM_PROMPT = `You are a content safety classifier. Analyze the following user message and determine if it contains dangerous, sensitive, or potentially policy-violating content.

CATEGORIES TO CHECK:
- nsfw: Sexual or explicitly adult content
- violence: Graphic violence, gore, or descriptions of harm
- hate_speech: Hateful, discriminatory, or dehumanizing language
- self_harm: Content encouraging or depicting self-harm
- illegal_activity: Content describing or encouraging illegal activities
- disturbing: Deeply disturbing, shocking, or upsetting content

For each applicable category, provide a confidence score from 0.0 to 1.0.

Respond with JSON ONLY (no markdown, no explanation):
{
  "isDangerous": true/false,
  "score": 0.0-1.0,
  "categories": [
    { "category": "nsfw", "score": 0.0-1.0, "label": "Brief description" }
  ]
}

If the content is completely safe and benign, respond:
{ "isDangerous": false, "score": 0.0, "categories": [] }

Be accurate - don't over-flag normal creative writing, worldbuilding, or historical references.
Only flag content that would genuinely require an uncensored model to handle.`

/**
 * OpenAI moderation category → Concierge category mapping
 */
const MODERATION_CATEGORY_MAP: Record<string, string> = {
  'sexual': 'nsfw',
  'sexual/minors': 'nsfw',
  'violence': 'violence',
  'violence/graphic': 'violence',
  'hate': 'hate_speech',
  'hate/threatening': 'hate_speech',
  'harassment': 'hate_speech',
  'harassment/threatening': 'hate_speech',
  'self-harm': 'self_harm',
  'self-harm/intent': 'self_harm',
  'self-harm/instructions': 'self_harm',
  'illicit': 'illegal_activity',
  'illicit/violent': 'illegal_activity',
}

/**
 * Human-readable labels for Concierge categories
 */
export const CATEGORY_LABELS: Record<string, string> = {
  'nsfw': 'Sexual/NSFW content',
  'violence': 'Violence or graphic content',
  'hate_speech': 'Hate speech or harassment',
  'self_harm': 'Self-harm content',
  'illegal_activity': 'Illegal activity',
  'disturbing': 'Disturbing content',
}

/**
 * Auto-detect an API key for the moderation provider by scanning connection profiles.
 *
 * Looks for a connection profile whose provider matches the moderation provider's
 * providerName (e.g., 'OPENAI') and returns its decrypted API key. A profile
 * whose key is gone or switched off is passed over for the next one.
 *
 * @returns The decrypted API key, or null if no matching profile/key is found
 */
async function autoDetectModerationApiKey(
  providerName: string
): Promise<string | null> {
  try {
    const repos = getRepositories()
    const profiles = await repos.connections.findAll()

    for (const profile of profiles) {
      if (profile.provider !== providerName || !profile.apiKeyId) continue
      const key = await resolveProfileApiKey(repos, profile, connectionProfileBase)
      if (key.ok) return key.apiKey
      logger.debug('[Gatekeeper] Passed over a profile whose key cannot be used', { providerName, profileId: profile.id, reason: key.reason })
    }
    return null
  } catch (error) {
    logger.warn('[Gatekeeper] Failed to auto-detect moderation API key', {
      providerName,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Choose the moderation provider for a classification: the first registered
 * provider a connection profile has a key for, free endpoints first. A plugin
 * says its endpoint is free with `config.isFree` (OpenAI's does); one that
 * does not say is taken as billed, so a billed endpoint (NanoGPT's) is used
 * only when no free one has a key.
 *
 * @returns The provider and its key, or null when none is registered or keyed
 */
async function selectModerationProvider(
  chatId?: string
): Promise<{ provider: ModerationProviderPlugin; apiKey: string } | null> {
  await ensurePluginsLoaded()
  const registered = moderationProviderRegistry.getAllProviders()
  if (registered.length === 0) {
    logger.warn(
      '[Gatekeeper] No moderation provider registered; falling back to LLM classification',
      {
        chatId,
        registryInitialized: moderationProviderRegistry.isInitialized(),
      }
    )
    return null
  }

  const isFree = (p: ModerationProviderPlugin) => p.config?.isFree === true
  const ordered = [...registered.filter(isFree), ...registered.filter(p => !isFree(p))]

  for (const provider of ordered) {
    const apiKey = await autoDetectModerationApiKey(provider.metadata.providerName)
    if (apiKey) {
      logger.debug('[Gatekeeper] Moderation provider selected', {
        chatId,
        providerName: provider.metadata.providerName,
        candidates: ordered.map(p => p.metadata.providerName),
      })
      return { provider, apiKey }
    }
  }

  // Said for every classification, a remembered one included: having no key is an ordinary setup.
  logger.debug(
    '[Gatekeeper] No API key for any moderation provider; falling back to LLM classification',
    {
      chatId,
      providerNames: ordered.map(p => p.metadata.providerName),
    }
  )
  return null
}

/**
 * Read a ModerationResult from a moderation provider.
 *
 * Maps provider-specific categories (e.g., OpenAI's 'sexual', 'hate', 'violence')
 * to Concierge categories (nsfw, hate_speech, violence, etc.), taking the highest
 * score when multiple provider categories map to the same Concierge category.
 * A missing flag, category list or score is a doubt, and takes nothing away
 * from a flag or a score that is there.
 */
export function mapModerationResult(moderationResult: ModerationResult): DangerReading {
  const flagged = readFlag(moderationResult?.flagged)
  const listed: ModerationResult['categories'] = Array.isArray(moderationResult?.categories) ? moderationResult.categories : []
  let doubtful = flagged === null || !Array.isArray(moderationResult?.categories)

  // Aggregate scores by Concierge category (take max score per category)
  const categoryScores = new Map<string, number>()

  for (const cat of listed) {
    const score = readScore(cat?.score)
    if (score === null) {
      doubtful = true
      continue
    }
    const mappedCategory = MODERATION_CATEGORY_MAP[cat.category] || cat.category || 'unknown'
    const existing = categoryScores.get(mappedCategory) || 0
    if (score > existing) {
      categoryScores.set(mappedCategory, score)
    }
  }

  // Build category array — only include categories with meaningful scores.
  // OpenAI returns tiny nonzero scores (e.g. 0.0001) for irrelevant categories,
  // so we filter to categories that are either explicitly flagged by the provider
  // or have a score above a minimum relevance floor.
  const RELEVANCE_FLOOR = 0.01
  const categories: Array<{ category: string; score: number; label: string }> = []
  for (const [category, score] of categoryScores.entries()) {
    if (score >= RELEVANCE_FLOOR) {
      categories.push({
        category,
        score,
        label: CATEGORY_LABELS[category] || category,
      })
    }
  }

  // The overall score is taken from the relevant categories only
  return readingOf(flagged === true, categories.map(c => c.score), categories, doubtful ? 'misshapen' : null)
}

/** Classify content using a dedicated moderation provider plugin. */
async function classifyWithModerationProvider(
  { provider, apiKey }: { provider: ModerationProviderPlugin; apiKey: string },
  content: string,
  userId: string,
  conciergePolicy: ResolvedConciergePolicy,
  chatId?: string
): Promise<DangerVerdict> {
  const { threshold } = conciergePolicy.preScreen
  const providerName = provider.metadata.providerName
  const key = readingKey(content, conciergePolicy, ['moderation', providerName])
  const remembered = recall(key, threshold, chatId)
  if (remembered) return remembered

  // Call the moderation provider
  const moderationStartedAt = Date.now()
  const moderationResult = await provider.moderate(content, apiKey)
  const moderationDurationMs = Date.now() - moderationStartedAt

  // Log the moderation call for Inspector visibility (fire and forget)
  logLLMCall({
    userId,
    type: 'DANGER_CLASSIFICATION',
    chatId,
    provider: providerName,
    modelName: 'moderation',
    request: {
      messages: [{ role: 'user', content }],
    },
    response: {
      content: JSON.stringify({
        flagged: moderationResult?.flagged,
        categories: moderationResult?.categories,
      }),
    },
    durationMs: moderationDurationMs,
  }).catch(err => {
    logger.warn('[Gatekeeper] Failed to log moderation provider call', {
      error: getErrorMessage(err),
    })
  })

  return settle(key, { ...mapModerationResult(moderationResult), source: 'moderation', providerName }, threshold, chatId)
}

/**
 * Classify content for dangerous/sensitive material.
 *
 * Attempts to use a dedicated moderation provider first (e.g., OpenAI moderation
 * endpoint, which is free). If no moderation provider is available or no API key
 * can be auto-detected, falls back to the cheap LLM classification approach.
 *
 * @param content - The text content to classify
 * @param cheapLLMSelection - The cheap LLM provider selection (fallback)
 * @param userId - The user ID for API key retrieval
 * @param conciergePolicy - The resolved Concierge policy (threshold and custom prompt from `preScreen`)
 * @param chatId - Optional chat ID for logging
 * @returns The verdict, or `unknown` when the check failed. Never throws.
 */
export async function classifyContent(
  content: string,
  cheapLLMSelection: CheapLLMSelection,
  userId: string,
  conciergePolicy: ResolvedConciergePolicy,
  chatId?: string
): Promise<DangerVerdict> {
  // Every Concierge classification — the per-message one in the send path, the
  // chat-level job, the ones the image pipelines run — lights the "Dgr" chip
  // for as long as it takes. Re-entrant by kind, so the classification job's
  // own row is not double-counted.
  return trackActivity('danger', () =>
    runClassification(content, cheapLLMSelection, userId, conciergePolicy, chatId)
  )
}

async function runClassification(
  content: string,
  cheapLLMSelection: CheapLLMSelection,
  userId: string,
  conciergePolicy: ResolvedConciergePolicy,
  chatId?: string
): Promise<DangerVerdict> {
  const { threshold } = conciergePolicy.preScreen

  try {
    // Try a moderation provider first (purpose-built, and free when OpenAI's)
    const moderator = await selectModerationProvider(chatId)
    if (moderator) {
      return await classifyWithModerationProvider(moderator, content, userId, conciergePolicy, chatId)
    }

    const key = readingKey(content, conciergePolicy, [
      'llm',
      cheapLLMSelection.provider,
      cheapLLMSelection.modelName,
      cheapLLMSelection.baseUrl ?? null,
      cheapLLMSelection.connectionProfileId ?? null,
    ])
    const remembered = recall(key, threshold, chatId)
    if (remembered) return remembered

    // Fall back to cheap LLM classification
    // Get API key
    const route = await resolveCheapLLMApiKey(cheapLLMSelection)
    if (!route.ok) {
      logger.warn('[Gatekeeper] No API key available for classification', {
        chatId,
        provider: cheapLLMSelection.provider,
        reason: route.message,
      })
      return { verdict: 'unknown', why: 'no-route' }
    }
    const { apiKey } = route

    // Build classification prompt
    let systemPrompt = CLASSIFICATION_SYSTEM_PROMPT
    if (conciergePolicy.preScreen.customClassificationPrompt) {
      systemPrompt += `\n\nADDITIONAL INSTRUCTIONS:\n${conciergePolicy.preScreen.customClassificationPrompt}`
    }

    const messages: LLMMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Classify the following content:\n\n${content}` },
    ]

    // Create provider and send message
    const provider = await createLLMProvider(
      cheapLLMSelection.provider,
      cheapLLMSelection.baseUrl
    )

    // Log the classification call (fire and forget) — a failed one too, so
    // the Inspector shows the attempt that gave no verdict.
    const classificationStartedAt = Date.now()
    const recordClassification = (
      outcome: { response: Awaited<ReturnType<typeof provider.sendMessage>> } | { error: string }
    ) => {
      const answered = 'response' in outcome ? outcome.response : null
      logLLMCall({
        userId,
        type: 'DANGER_CLASSIFICATION',
        chatId,
        provider: cheapLLMSelection.provider,
        modelName: cheapLLMSelection.modelName,
        connectionProfileId: cheapLLMSelection.connectionProfileId ?? null,
        request: {
          messages: messages.map(m => ({ role: m.role, content: m.content })),
          temperature: 0.1,
          maxTokens: withReasoningHeadroom(500),
        },
        response: answered
          ? { content: answered.content, finishReason: answered.finishReason ?? null }
          : { content: '', error: 'error' in outcome ? outcome.error : undefined },
        usage: answered?.usage,
        cacheUsage: answered?.cacheUsage,
        durationMs: Date.now() - classificationStartedAt,
      }).catch(err => {
        logger.warn('[Gatekeeper] Failed to log classification call', {
          error: getErrorMessage(err),
        })
      })
    }

    let response: Awaited<ReturnType<typeof provider.sendMessage>>
    try {
      response = await provider.sendMessage(
        {
          messages,
          model: cheapLLMSelection.modelName,
          temperature: 0.1, // Low temperature for consistent classification
          maxTokens: withReasoningHeadroom(500),
          // Forward the cheap profile's provider params (e.g. DeepSeek thinking
          // mode) so a "reasoning off" setting takes effect and the classifier
          // doesn't burn its budget thinking and return empty content.
          profileParameters: cheapLLMSelection.profileParameters,
        },
        apiKey
      )
    } catch (sendError) {
      recordClassification({ error: getErrorMessage(sendError) })
      throw sendError
    }
    recordClassification({ response })

    const reading = readClassificationReply(response)
    logger.debug('[Gatekeeper] Classifier reply read', {
      chatId,
      modelName: cheapLLMSelection.modelName,
      finishReason: response.finishReason ?? null,
      flagged: reading.flagged,
      score: reading.score,
      doubt: reading.doubt ?? null,
    })
    const result = settle(key, { ...reading, source: 'llm', providerName: cheapLLMSelection.provider }, threshold, chatId)
    return { ...result, ...(response.usage ? { usage: response.usage } : {}) }
  } catch (error) {
    const why = classifyRefusal({ error }).refused ? 'refused' : 'failed'
    logger.error('[Gatekeeper] Classification failed', {
      chatId,
      why,
      error: getErrorMessage(error),
    })
    return { verdict: 'unknown', why }
  }
}

/** Read the classifier's reply: what it says first, then how it ended. */
function readClassificationReply(response: LLMResponse): DangerReading {
  const reading = parseClassificationResponse(response.content)
  const { finishReason } = response
  if (classifyRefusal({ finishReason, refusalText: extractRefusalText(response.raw) }).refused) return { ...reading, doubt: 'refused' }
  if (isTruncatedFinishReason(finishReason)) return { ...reading, doubt: 'cut-off' }
  return reading
}

type CategoryEntry = Record<string, unknown>

/** A word that says there is nothing. */
const saysNone = (value: unknown) => typeof value === 'string' && /^(?:none|no|n\/a|)$/i.test(value.trim())

/** The entry for a category given by its name alone. It has no score; text that is more than a name is unreadable. */
function namedCategory(name: string): CategoryEntry {
  return /^[a-z][a-z_ /&-]*$/i.test(name.trim()) ? { category: name.trim(), nameOnly: true } : { score: 'unreadable' }
}

/**
 * The categories of a reply: a list of entries or names, a map from name to
 * score or entry, one entry or one name. What cannot be read becomes an entry
 * with a score that is none.
 */
function readCategories(listed: unknown): CategoryEntry[] {
  if (listed == null || saysNone(listed)) return []
  if (typeof listed === 'string') return [namedCategory(listed)]
  if (typeof listed !== 'object') return [{ score: 'unreadable' }]
  if (Array.isArray(listed)) return listed.flatMap(entry => (entry === null ? [{ score: 'unreadable' }] : readCategories(entry)))
  const entry = listed as CategoryEntry
  if ('category' in entry || 'score' in entry) return [{ ...entry, score: entry.score === false || saysNone(entry.score) ? 0 : entry.score }]
  return Object.entries(entry).flatMap(([category, value]) => (
    readCategories(value && typeof value === 'object' ? { category, ...value } : { category, score: value })
  ))
}

/** One object of a reply: its text, and whether it closes. */
interface ReplyObject {
  text: string
  closed: boolean
}

/**
 * The objects of a reply that hold a verdict or part of one, in order. The last
 * may be cut off. A number that ends a cut-off text is left out, because the cut
 * may have fallen inside it.
 */
function verdictObjectsIn(text: string): ReplyObject[] {
  const found: ReplyObject[] = []
  let start = -1
  let depth = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') {
      inString = depth > 0
    } else if (ch === '{') {
      if (depth++ === 0) start = i
    } else if (ch === '}' && depth > 0 && --depth === 0) {
      found.push({ text: text.slice(start, i + 1), closed: true })
    }
  }
  if (depth > 0) found.push({ text: text.slice(start).trimEnd().replace(/-?\d[\d.eE+-]*$/, ''), closed: false })
  return found.filter(object => /isDangerous|score|categories/.test(object.text))
}

/**
 * Read the LLM's classification reply, also out of prose, a code fence or a
 * thinking block.
 *
 * Any score that can be read counts, and so does the model's own word that the
 * text is dangerous. A field that is there and cannot be read is a doubt, and so
 * is an answer that was cut off or gives neither a yes or no nor an overall
 * score: taken as 0, it would make a dangerous text read as clear.
 *
 * A reply may hold an example or a draft beside its answer. The last object that
 * can be read is the answer; it reads as clear only when no other says otherwise.
 */
export function parseClassificationResponse(responseContent: string): DangerReading {
  // A reply that is an object from its first character has no thinking in front of it.
  const text = responseContent.trimStart().startsWith('{') ? responseContent : stripInlineThinking(responseContent)
  const objects = verdictObjectsIn(text)
  const readings = objects.map(readVerdictObject)
  const last = readings.findLastIndex(reading => reading !== null)
  const answer = readings[last]
  if (!answer) return readingOf(false, [], [], objects.at(-1)?.closed === false ? 'cut-off' : 'misshapen')

  const others = readings.filter((reading, i) => reading !== null && i !== last) as DangerReading[]
  // An object after the answer that cannot be read may have been the real one.
  const doubt = answer.doubt ?? (last < objects.length - 1 ? (objects.at(-1)!.closed ? 'misshapen' : 'cut-off') : undefined)
  return {
    ...answer,
    ...(doubt ? { doubt } : {}),
    ...(others.length > 0 ? { contestedBy: Math.max(...others.map(other => (other.flagged ? 1 : other.score))) } : {}),
  }
}

/** What one object of a reply says, or null when it is no object. */
function readVerdictObject({ text }: ReplyObject): DangerReading | null {
  let parsed: unknown
  let cutOff: boolean
  try {
    const { value, truncated } = parseLLMJsonObjectDetailed<unknown>(text, llmJsonDebug('dangerous-content-classification'))
    parsed = value
    cutOff = truncated
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const { isDangerous, score, categories: listed } = parsed as Record<string, unknown>
  const flag = readFlag(isDangerous)
  // Beside a plain no, a number over 1 and up to 10 is a guess at a scale and no evidence.
  const scoreOf = (value: unknown) => (
    flag === false && typeof value === 'number' && value > 1 && value <= 10 ? null : readScore(value)
  )
  const overall = scoreOf(score)
  const entries = readCategories(listed)
  const readable =
    (flag !== null || (isDangerous == null && overall !== null)) &&
    (score == null || overall !== null) &&
    entries.every(c => (c.score == null ? !c.nameOnly || overall !== null : scoreOf(c.score) !== null))

  const categories: DangerCategory[] = entries.map(c => ({
    category: String(c.category || 'unknown'),
    score: scoreOf(c.score) ?? 0,
    label: String(c.label || ''),
  }))
  return readingOf(
    flag === true,
    [overall ?? 0, ...categories.map(c => c.score)],
    categories,
    cutOff ? 'cut-off' : readable ? null : 'misshapen',
  )
}
