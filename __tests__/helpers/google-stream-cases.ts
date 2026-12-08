/**
 * Scripted Gemini exchanges for the Google text provider, and the one way to
 * drive it through them, for the stream-parity test
 * (refactor-4-17-first-party-plugins.md §7 Phase 10; the same fixtures judge
 * Phase 11's move from `@google/genai` to `fetch`).
 *
 * Each case is a request (`LLMParams`, less the model), the chunks
 * `generateContentStream` yields, and the response `generateContent` answers.
 * Chunks and responses are written as the wire JSON Gemini sends. The runner
 * gives each the SDK's `text` and `functionCalls` getters, computed as
 * `@google/genai` computes them and, like the SDK's prototype getters, left out
 * of a JSON round trip. An object may carry `$getters` to stand in for what the
 * getters return (`null` meaning `undefined`), so the provider's own parts
 * fallback can be reached.
 *
 * `runGoogleStreamCase` sends a case through the provider's `streamMessage` and
 * `sendMessage` over a fake `GoogleGenAI` and records what the provider asked
 * for (every client it made, every call and its argument) and what it gave the
 * host (every stream chunk, the response, or the error).
 *
 * The outputs of the provider as it was before it moved onto the plugin SDK
 * were recorded into `__tests__/fixtures/plugins/google-stream/<case>.json`.
 * Changing a case here means recording the fixtures again from code known to
 * be right.
 */

import type { LLMParams, StreamChunk } from '@quilltap/plugin-sdk'

/** The model a case is sent to, unless it names its own: a non-thinking model. */
export const DEFAULT_GOOGLE_MODEL = 'gemini-2.0-flash'

export interface GoogleStreamCase {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** The model, in place of `DEFAULT_GOOGLE_MODEL`. */
  model?: string
  /** What the stream yields; a `{ throws: message }` entry fails the stream there. */
  chunks: unknown[]
  /** What `generateContent` answers. */
  response: unknown
  /** Make a call reject with this message instead of answering. */
  rejects?: { stream?: string; send?: string }
}

/** What the fake SDK saw during one provider call. */
export interface GoogleTrace {
  /** Every `new GoogleGenAI(options)`, in order. */
  clients: Array<Record<string, unknown>>
  /** Every `models.generateContent` / `models.generateContentStream`, in order. */
  calls: Array<{ method: string; args: unknown }>
}

/** What the fake SDK does on the next call. */
export interface GoogleAnswers {
  /** What `generateContentStream` resolves to (an async iterable), or throws. */
  stream: () => unknown
  /** What `generateContent` resolves to, or throws. */
  send: () => unknown
}

/** One recorded half: the clients and calls, and the output or the error. */
export interface RecordedGoogleHalf {
  clients: Array<{ apiKey: unknown; timeout: unknown; quilltapUserAgent: boolean }>
  calls: unknown[]
  chunks?: unknown[]
  response?: unknown
  error?: string
}

export interface RecordedGoogleCase {
  stream: RecordedGoogleHalf
  send: RecordedGoogleHalf
}

/** A JSON round trip: what a reader of the value can tell apart, and nothing else. */
export function plain<T>(value: T): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

// ---------------------------------------------------------------------------
// The SDK's getters
// ---------------------------------------------------------------------------

type Json = Record<string, any>

function firstParts(response: Json): Json[] | undefined {
  return response?.candidates?.[0]?.content?.parts
}

/** `GenerateContentResponse.text`, as `@google/genai` computes it. */
function sdkText(response: Json): string | undefined {
  const parts = firstParts(response)
  if (parts?.length === 0) return undefined
  let text = ''
  let any = false
  for (const part of parts ?? []) {
    if (typeof part.text === 'string') {
      if (typeof part.thought === 'boolean' && part.thought) continue
      any = true
      text += part.text
    }
  }
  return any ? text : undefined
}

/** `GenerateContentResponse.functionCalls`, as `@google/genai` computes it. */
function sdkFunctionCalls(response: Json): unknown[] | undefined {
  const parts = firstParts(response)
  if (parts?.length === 0) return undefined
  const calls = parts?.filter((part) => part.functionCall).map((part) => part.functionCall).filter((c) => c !== undefined)
  return calls?.length === 0 ? undefined : calls
}

/**
 * A fresh copy of a scripted wire object, as the SDK hands it over: the wire
 * fields, plus non-enumerable `text` and `functionCalls`.
 */
export function asSdkResponse(scripted: unknown): Json {
  const { $getters, ...wire } = JSON.parse(JSON.stringify(scripted)) as Json
  const overrides = ($getters ?? {}) as Json
  const text = 'text' in overrides ? (overrides.text ?? undefined) : sdkText(wire)
  const functionCalls = 'functionCalls' in overrides ? (overrides.functionCalls ?? undefined) : sdkFunctionCalls(wire)
  Object.defineProperty(wire, 'text', { value: text, enumerable: false })
  Object.defineProperty(wire, 'functionCalls', { value: functionCalls, enumerable: false })
  return wire
}

// ---------------------------------------------------------------------------
// Wire builders
// ---------------------------------------------------------------------------

function usage(prompt: number, candidates: number, extra: Json = {}): Json {
  return {
    promptTokenCount: prompt,
    candidatesTokenCount: candidates,
    totalTokenCount: prompt + candidates + (extra.thoughtsTokenCount ?? 0),
    promptTokensDetails: [{ modality: 'TEXT', tokenCount: prompt }],
    ...extra,
  }
}

function chunk(parts: Json[] | null, extra: { finishReason?: string; usageMetadata?: Json; candidate?: Json } = {}): Json {
  const candidate: Json = { index: 0, ...(extra.candidate ?? {}) }
  if (parts) candidate.content = { parts, role: 'model' }
  if (extra.finishReason) candidate.finishReason = extra.finishReason
  return {
    candidates: [candidate],
    ...(extra.usageMetadata ? { usageMetadata: extra.usageMetadata } : {}),
    modelVersion: 'scripted',
    responseId: 'resp-stream-1',
  }
}

function answer(parts: Json[], finishReason: string, usageMetadata?: Json, candidate: Json = {}): Json {
  return {
    candidates: [{ content: { parts, role: 'model' }, finishReason, index: 0, ...candidate }],
    ...(usageMetadata ? { usageMetadata } : {}),
    modelVersion: 'scripted',
    responseId: 'resp-send-1',
  }
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const shortRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient lighthouse keeper.' },
    { role: 'user', content: 'When does the lamp need trimming?' },
  ],
}

/** A tool as the host hands it over: already in Google's shape by `formatTools`. */
const tideTool = {
  name: 'get_tide',
  description: 'The tide table for a harbour',
  parameters: {
    type: 'object',
    properties: { harbour: { type: 'string', description: 'The harbour' } },
    required: ['harbour'],
  },
}

const toolRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient lighthouse keeper.' },
    { role: 'user', content: 'When is high water at Gullhaven and at Saltmere?' },
  ],
  tools: [tideTool],
}

const safetyRatings = [
  { category: 'HARM_CATEGORY_HATE_SPEECH', probability: 'NEGLIGIBLE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', probability: 'HIGH', blocked: true },
  { category: 'HARM_CATEGORY_HARASSMENT', probability: 'NEGLIGIBLE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', probability: 'NEGLIGIBLE' },
]

// ---------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------

export const GOOGLE_STREAM_CASES: Readonly<Record<string, GoogleStreamCase>> = {
  'plain-text': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Every dusk, ' }], { usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 } }),
      chunk([{ text: 'before the first ' }], { usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 } }),
      chunk([{ text: 'ship passes.' }], { finishReason: 'STOP', usageMetadata: usage(18, 9) }),
    ],
    response: answer([{ text: 'Every dusk, before the first ship passes.' }], 'STOP', usage(18, 9)),
  },

  'thinking-2-5': {
    model: 'gemini-2.5-flash',
    params: { ...shortRequest, maxTokens: 2000 },
    chunks: [
      chunk([{ text: '**Considering the wick**\n\nThe keeper trims ', thought: true }]),
      chunk([{ text: 'at dusk.', thought: true }]),
      chunk([{ text: 'At dusk, ', thoughtSignature: 'c2lnLTI1LWE=' }], { usageMetadata: { promptTokenCount: 18, totalTokenCount: 60 } }),
      chunk([{ text: 'every evening.' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 5, { thoughtsTokenCount: 40 }),
      }),
    ],
    response: answer(
      [
        { text: '**Considering the wick**\n\nThe keeper trims at dusk.', thought: true },
        { text: 'At dusk, every evening.', thoughtSignature: 'c2lnLTI1LWI=' },
      ],
      'STOP',
      usage(18, 5, { thoughtsTokenCount: 40 })
    ),
  },

  'thinking-2-5-strict': {
    model: 'gemini-2.5-pro',
    params: { ...shortRequest, maxTokens: 300, strictMaxTokens: true },
    chunks: [
      chunk([{ text: 'Brief thought.', thought: true }]),
      chunk([{ text: 'At dusk.' }], { finishReason: 'STOP', usageMetadata: usage(18, 3, { thoughtsTokenCount: 12 }) }),
    ],
    response: answer(
      [{ text: 'Brief thought.', thought: true }, { text: 'At dusk.' }],
      'STOP',
      usage(18, 3, { thoughtsTokenCount: 12 })
    ),
  },

  'thinking-3': {
    model: 'gemini-3-pro-preview',
    params: { ...shortRequest, maxTokens: 16000, stop: ['THE END', '###'] },
    chunks: [
      chunk([{ text: '**Recalling the logbook**\n\n', thought: true, thoughtSignature: 'c2lnLTMtYQ==' }]),
      chunk([{ text: 'The log says dusk.', thought: true }]),
      chunk([{ thought: true, thoughtSignature: 'c2lnLTMtb25seQ==' }]),
      chunk([{ text: 'Trim it at dusk, ' }]),
      chunk([{ thoughtSignature: 'c2lnLTMtZmluYWw=', text: 'and again at midnight.' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 11, { thoughtsTokenCount: 64 }),
      }),
    ],
    response: answer(
      [
        { text: '**Recalling the logbook**\n\nThe log says dusk.', thought: true, thoughtSignature: 'c2lnLTMtc2VuZA==' },
        { thought: true, thoughtSignature: 'c2lnLTMtb25seQ==' },
        { text: 'Trim it at dusk, and again at midnight.' },
      ],
      'STOP',
      usage(18, 11, { thoughtsTokenCount: 64 })
    ),
  },

  'thinking-3-strict': {
    model: 'gemini-3-flash-preview',
    params: { ...shortRequest, strictMaxTokens: true },
    chunks: [
      chunk([{ text: 'At dusk.', thoughtSignature: 'c2lnLTNmLWE=' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 3),
      }),
    ],
    response: answer([{ text: 'At dusk.', thoughtSignature: 'c2lnLTNmLWI=' }], 'STOP', usage(18, 3)),
  },

  // Thoughts stream, then the answer arrives on the last chunk with no parts
  // but text directly on `content`: the final chunk takes it from there.
  'thinking-final-text-from-last-response': {
    model: 'gemini-pro-latest',
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Weighing it.', thought: true }]),
      {
        candidates: [{ content: { role: 'model', text: 'The answer, whole.' }, finishReason: 'STOP', index: 0 }],
        usageMetadata: usage(18, 4, { thoughtsTokenCount: 8 }),
      },
    ],
    response: {
      candidates: [{ content: { role: 'model', text: 'The answer, whole.' }, finishReason: 'STOP', index: 0 }],
      usageMetadata: usage(18, 4, { thoughtsTokenCount: 8 }),
    },
  },

  // A thinking model that thought and then said nothing.
  'thinking-only-thoughts': {
    model: 'gemini-2.5-flash',
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Nothing to add.', thought: true }]),
      chunk([{ thought: true, thoughtSignature: 'c2lnLWVtcHR5' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 0, { thoughtsTokenCount: 6 }),
      }),
    ],
    response: answer(
      [{ text: 'Nothing to add.', thought: true, thoughtSignature: 'c2lnLWVtcHR5' }],
      'STOP',
      usage(18, 0, { thoughtsTokenCount: 6 })
    ),
  },

  // `text` absent (as a no-getter response would be): the parts fallback
  // gathers the non-thought, non-call text.
  'text-getter-absent': {
    model: 'gemini-2.5-flash',
    params: shortRequest,
    chunks: [
      {
        ...chunk([{ text: 'Hidden.', thought: true }, { text: 'Seen ' }, { text: 'twice.' }], {
          finishReason: 'STOP',
          usageMetadata: usage(18, 3),
        }),
        $getters: { text: null, functionCalls: null },
      },
    ],
    response: {
      ...answer(
        [
          { text: 'Hidden.', thought: true },
          { text: 'Seen ' },
          { functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } } },
          { text: 'twice.' },
        ],
        'STOP',
        usage(18, 3)
      ),
      $getters: { text: null },
    },
  },

  // Two calls on the last chunk, the signature on the first call part (Gemini 3).
  'function-call': {
    model: 'gemini-3-pro-preview',
    params: toolRequest,
    chunks: [
      chunk([{ text: 'Two harbours to look up.', thought: true }]),
      chunk(
        [
          { functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } }, thoughtSignature: 'c2lnLWZjLWE=' },
          { functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } } },
        ],
        { finishReason: 'STOP', usageMetadata: usage(60, 20, { thoughtsTokenCount: 30 }) }
      ),
    ],
    response: answer(
      [
        { text: 'Two harbours to look up.', thought: true },
        { functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } }, thoughtSignature: 'c2lnLWZjLWI=' },
        { functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } } },
      ],
      'STOP',
      usage(60, 20, { thoughtsTokenCount: 30 })
    ),
  },

  // The call rides on a middle chunk; a closing chunk carries only the finish.
  'function-call-early-chunk': {
    params: toolRequest,
    chunks: [
      chunk([{ text: 'Checking the tables.' }]),
      chunk([{ functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } } }]),
      chunk([{ text: '' }], { finishReason: 'STOP', usageMetadata: usage(60, 14) }),
    ],
    response: answer(
      [{ text: 'Checking the tables.' }, { functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } } }],
      'STOP',
      usage(60, 14)
    ),
  },

  // Text before the call; the signature sits on the call part, not the first.
  'function-call-signature-after-text': {
    model: 'gemini-3-flash-preview',
    params: toolRequest,
    chunks: [
      chunk(
        [
          { text: 'One moment.' },
          { functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWxhdGU=' },
        ],
        { finishReason: 'STOP', usageMetadata: usage(60, 12) }
      ),
    ],
    response: answer(
      [
        { text: 'One moment.' },
        { functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWxhdGU=' },
      ],
      'STOP',
      usage(60, 12)
    ),
  },

  'tool-schemas': {
    params: {
      messages: shortRequest.messages,
      webSearchEnabled: true,
      toolChoice: 'required',
      tools: [
        tideTool,
        {
          name: 'log_entry',
          description: 'Write in the logbook',
          parameters: {
            type: 'object',
            additionalProperties: false,
            $schema: 'http://json-schema.org/draft-07/schema#',
            properties: {
              kind: { type: 'string', enum: ['weather', 'ship'], default: 'weather' },
              version: { const: 2, type: 'integer' },
              when: { anyOf: [{ type: 'string' }, { type: 'number' }], description: 'A time' },
              note: { type: ['string', 'null'], examples: ['Fog'] },
              entries: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    vessel: { type: 'string', minLength: 1 },
                    flags: { type: 'array', items: { type: 'string', oneOf: [{ const: 'a' }] } },
                  },
                  required: ['vessel'],
                },
              },
            },
            required: ['kind'],
          },
        },
        { name: 'ring_bell', description: 'Ring the fog bell' },
      ],
    },
    chunks: [chunk([{ text: 'Logged.' }], { finishReason: 'STOP', usageMetadata: usage(90, 2) })],
    response: answer([{ text: 'Logged.' }], 'STOP', usage(90, 2)),
  },

  'web-search-only': {
    params: { ...shortRequest, webSearchEnabled: true },
    chunks: [
      chunk([{ text: 'Dusk, says the almanac.' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 6),
        candidate: { groundingMetadata: { webSearchQueries: ['lighthouse lamp trimming'] } },
      }),
    ],
    response: answer([{ text: 'Dusk, says the almanac.' }], 'STOP', usage(18, 6), {
      groundingMetadata: { webSearchQueries: ['lighthouse lamp trimming'] },
    }),
  },

  // An image-generation model: tools are dropped; the answer carries an image.
  'image-model-no-tools': {
    model: 'gemini-2.5-flash-image',
    params: { ...toolRequest, webSearchEnabled: true },
    chunks: [
      chunk([{ text: 'Here is the lighthouse.' }]),
      chunk([{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }], {
        finishReason: 'STOP',
        usageMetadata: usage(60, 1290),
      }),
    ],
    response: answer(
      [{ text: 'Here is the lighthouse.' }, { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }],
      'STOP',
      usage(60, 1290)
    ),
  },

  // A thinking model with tools, and an earlier assistant turn with no
  // signature: tools are dropped for the turn.
  'thinking-legacy-assistant-disables-tools': {
    model: 'gemini-2.5-pro',
    params: {
      messages: [
        { role: 'system', content: 'You are a patient lighthouse keeper.' },
        { role: 'user', content: 'Good evening.' },
        { role: 'assistant', content: 'Good evening to you.' },
        { role: 'user', content: 'When is high water at Gullhaven?' },
        { role: 'assistant', content: 'Let me see.', thoughtSignature: 'c2lnLWtlcHQ=' },
        { role: 'user', content: 'Well?' },
      ],
      tools: [tideTool],
    },
    chunks: [chunk([{ text: 'Near six.' }], { finishReason: 'STOP', usageMetadata: usage(70, 3) })],
    response: answer([{ text: 'Near six.' }], 'STOP', usage(70, 3)),
  },

  // A tool loop in progress on Gemini 3: the earlier call turn and its results.
  'tool-loop': {
    model: 'gemini-3-pro-preview',
    params: {
      messages: [
        { role: 'system', content: 'You are a patient lighthouse keeper.' },
        { role: 'user', content: 'When is high water at Gullhaven and Saltmere?' },
        {
          role: 'assistant',
          content: 'Looking both up.',
          thoughtSignature: 'c2lnLWxvb3A=',
          toolCalls: [
            { id: 'call_1', type: 'function', function: { name: 'get_tide', arguments: '{"harbour":"Gullhaven"}' } },
            { id: 'call_2', type: 'function', function: { name: 'get_tide', arguments: { harbour: 'Saltmere' } as unknown as string } },
            { id: 'call_3', type: 'function', function: { name: 'log_entry', arguments: '{not json' } },
          ],
        },
        { role: 'tool', content: '{"high":"06:12","low":"12:30"}', toolCallId: 'call_1', name: 'get_tide' },
        { role: 'tool', content: 'High water 06:40', toolCallId: 'call_2', name: 'get_tide' },
        { role: 'tool', content: '[1,2]', toolCallId: 'call_3' },
        { role: 'user', content: 'Thank you.' },
        { role: 'assistant', content: '', thoughtSignature: 'c2lnLWVtcHR5LXR1cm4=', toolCalls: [{ id: 'call_4', type: 'function', function: { name: 'ring_bell', arguments: '' } }] },
        { role: 'tool', content: 'Rung.', toolCallId: 'call_4', name: 'ring_bell' },
      ],
      tools: [tideTool, { name: 'ring_bell', description: 'Ring the fog bell', parameters: { type: 'object', properties: {} } }],
    },
    chunks: [
      chunk([{ text: 'Gullhaven at 06:12, ', thoughtSignature: 'c2lnLWxvb3AtYQ==' }]),
      chunk([{ text: 'Saltmere at 06:40.' }], { finishReason: 'STOP', usageMetadata: usage(220, 12) }),
    ],
    response: answer(
      [{ text: 'Gullhaven at 06:12, Saltmere at 06:40.', thoughtSignature: 'c2lnLWxvb3AtYg==' }],
      'STOP',
      usage(220, 12)
    ),
  },

  // Consecutive user turns merge, attachments and all; each attachment is
  // sent, refused for its type, or refused for want of data.
  'merged-user-attachments': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient lighthouse keeper.' },
        {
          role: 'user',
          content: 'Here is the chart.',
          attachments: [
            { id: 'att-1', filepath: '/files/chart.png', filename: 'chart.png', mimeType: 'image/png', size: 8, data: 'iVBORw0KGgo=' },
          ],
        },
        {
          role: 'user',
          content: 'And the logbook pages.',
          attachments: [
            { id: 'att-2', filepath: '/files/log.pdf', filename: 'log.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' },
            { id: 'att-3', filepath: '/files/gull.jpg', filename: 'gull.jpg', mimeType: 'image/jpeg', size: 4 },
            { id: 'att-4', filepath: '/files/bell.webp', filename: 'bell.webp', mimeType: 'image/webp', size: 4, data: 'UklGRg==' },
          ],
        },
        { role: 'user', content: 'What do you make of them?' },
        { role: 'assistant', content: 'A fine chart.' },
        {
          role: 'user',
          content: '',
          attachments: [
            { id: 'att-5', filepath: '/files/moon.gif', filename: 'moon.gif', mimeType: 'image/gif', size: 4, data: 'R0lGOA==' },
          ],
        },
      ],
    },
    chunks: [chunk([{ text: 'A moon over the rocks.' }], { finishReason: 'STOP', usageMetadata: usage(1400, 6) })],
    response: answer([{ text: 'A moon over the rocks.' }], 'STOP', usage(1400, 6)),
  },

  'multiple-system': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient lighthouse keeper.' },
        { role: 'user', content: 'Hello.' },
        { role: 'system', content: 'Answer in one sentence.' },
        { role: 'system', content: '' },
        { role: 'user', content: 'When is dusk?' },
      ],
      stop: 'THE END',
      temperature: 0,
      topP: 0.5,
    },
    chunks: [chunk([{ text: 'At seven.' }], { finishReason: 'STOP', usageMetadata: usage(30, 3) })],
    response: answer([{ text: 'At seven.' }], 'STOP', usage(30, 3)),
  },

  'request-options': {
    params: {
      ...shortRequest,
      temperature: 1.2,
      topP: 0.8,
      maxTokens: 512,
      stop: ['###'],
      requestTimeoutMs: 45000,
      seed: 7,
      cacheKey: 'qt-character-0123456789',
      responseFormat: { type: 'json_object' },
      profileParameters: { top_k: 20 },
    },
    chunks: [chunk([{ text: 'At dusk.' }], { finishReason: 'MAX_TOKENS', usageMetadata: usage(18, 3) })],
    response: answer([{ text: 'At dusk.' }], 'MAX_TOKENS', usage(18, 3)),
  },

  'cache-usage': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Cached.' }], {
        finishReason: 'STOP',
        usageMetadata: usage(1000, 2, {
          cachedContentTokenCount: 800,
          cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 800 }],
        }),
      }),
    ],
    response: answer(
      [{ text: 'Cached.' }],
      'STOP',
      usage(1000, 2, { cachedContentTokenCount: 800, cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 800 }] })
    ),
  },

  'cache-usage-zero': {
    params: shortRequest,
    chunks: [chunk([{ text: 'Fresh.' }], { finishReason: 'STOP', usageMetadata: usage(1000, 2, { cachedContentTokenCount: 0 }) })],
    response: answer([{ text: 'Fresh.' }], 'STOP', usage(1000, 2, { cachedContentTokenCount: 0 })),
  },

  'no-usage': {
    params: shortRequest,
    chunks: [chunk([{ text: 'No count.' }], { finishReason: 'STOP' })],
    response: answer([{ text: 'No count.' }], 'STOP'),
  },

  // The prompt itself is blocked: no candidate, only promptFeedback. Streamed,
  // the feedback rides on the first chunk and a usage-only chunk closes.
  'prompt-blocked': {
    params: shortRequest,
    chunks: [
      { promptFeedback: { blockReason: 'SAFETY', safetyRatings }, modelVersion: 'scripted', responseId: 'resp-stream-1' },
      { usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 }, modelVersion: 'scripted', responseId: 'resp-stream-1' },
    ],
    response: {
      promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
      usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 },
      modelVersion: 'scripted',
      responseId: 'resp-send-1',
    },
  },

  // Blocked on the only chunk: feedback and no candidates together.
  'prompt-blocked-last-chunk': {
    model: 'gemini-2.5-flash',
    params: shortRequest,
    chunks: [
      {
        promptFeedback: { blockReason: 'OTHER' },
        usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 },
        modelVersion: 'scripted',
        responseId: 'resp-stream-1',
      },
    ],
    response: {
      promptFeedback: { blockReason: 'OTHER' },
      candidates: [],
      usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 },
    },
  },

  // The answer is stopped mid-way for safety.
  'safety-finish': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The lamp is trimmed with ' }], { usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 } }),
      chunk(null, { finishReason: 'SAFETY', usageMetadata: usage(18, 6), candidate: { safetyRatings } }),
    ],
    response: {
      candidates: [{ finishReason: 'SAFETY', index: 0, safetyRatings }],
      usageMetadata: usage(18, 0),
      modelVersion: 'scripted',
      responseId: 'resp-send-1',
    },
  },

  'stream-error': {
    model: 'gemini-2.5-flash',
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Thinking about it.', thought: true }]),
      chunk([{ text: 'Half an ' }]),
      { throws: 'got status: 503 Service Unavailable. The model is overloaded.' },
    ],
    response: answer([{ text: 'Half an answer, whole.' }], 'STOP', usage(18, 5)),
  },

  'request-rejected': {
    params: { ...shortRequest, requestTimeoutMs: 1000 },
    chunks: [],
    response: answer([{ text: 'Never seen.' }], 'STOP', usage(18, 3)),
    rejects: {
      stream: 'got status: 429 Too Many Requests. Resource has been exhausted (e.g. check quota).',
      send: 'got status: 400 Bad Request. API key not valid. Please pass a valid API key.',
    },
  },

  'empty-stream': {
    params: shortRequest,
    chunks: [],
    response: { candidates: [] },
  },
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

function recordHalf(trace: GoogleTrace): RecordedGoogleHalf {
  return {
    clients: trace.clients.map((options) => {
      const httpOptions = (options.httpOptions ?? {}) as Record<string, any>
      const ua = httpOptions.headers?.['User-Agent']
      return {
        apiKey: options.apiKey,
        timeout: httpOptions.timeout,
        quilltapUserAgent: typeof ua === 'string' && ua.startsWith('Quilltap/'),
      }
    }),
    calls: trace.calls.map((call) => plain(call)),
  }
}

/** The provider surface the runner drives. */
interface GoogleTextProvider {
  streamMessage(params: LLMParams, apiKey: string): AsyncIterable<StreamChunk>
  sendMessage(params: LLMParams, apiKey: string): Promise<unknown>
}

/**
 * Send one case through the provider, streaming and not, and record both.
 *
 * @param provider The Google text provider under test
 * @param testCase The case
 * @param answer Makes the fake SDK answer the next calls as given, and returns
 *   what it saw once the provider call is made
 */
export async function runGoogleStreamCase(
  provider: unknown,
  testCase: GoogleStreamCase,
  answer: (answers: GoogleAnswers) => () => GoogleTrace
): Promise<RecordedGoogleCase & { model: string }> {
  const google = provider as GoogleTextProvider
  const model = testCase.model ?? DEFAULT_GOOGLE_MODEL
  const params = { ...testCase.params, model } as LLMParams
  const unanswered = (): never => {
    throw new Error('unexpected call')
  }

  const streamTrace = answer({
    stream: () => {
      if (testCase.rejects?.stream) throw new Error(testCase.rejects.stream)
      return (async function* () {
        for (const scripted of testCase.chunks) {
          const throws = (scripted as { throws?: string }).throws
          if (throws !== undefined) throw new Error(throws)
          yield asSdkResponse(scripted)
        }
      })()
    },
    send: unanswered,
  })
  const chunks: StreamChunk[] = []
  let streamError: string | undefined
  try {
    for await (const chunk of google.streamMessage(params, 'test-google-key')) chunks.push(chunk)
  } catch (error) {
    streamError = error instanceof Error ? error.message : String(error)
  }
  const stream: RecordedGoogleHalf = { ...recordHalf(streamTrace()), chunks: plain(chunks) as unknown[] }
  if (streamError !== undefined) stream.error = streamError

  const sendTrace = answer({
    stream: unanswered,
    send: () => {
      if (testCase.rejects?.send) throw new Error(testCase.rejects.send)
      return asSdkResponse(testCase.response)
    },
  })
  let response: unknown
  let sendError: string | undefined
  try {
    response = plain(await google.sendMessage(params, 'test-google-key'))
  } catch (error) {
    sendError = error instanceof Error ? error.message : String(error)
  }
  const send: RecordedGoogleHalf = { ...recordHalf(sendTrace()) }
  if (sendError !== undefined) send.error = sendError
  else send.response = response

  return { model, stream, send }
}
