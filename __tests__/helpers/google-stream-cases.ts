/**
 * Scripted Gemini exchanges for the Google text provider, written as the
 * bytes Gemini's HTTP API sends, and the one way to drive the provider through
 * them, for the stream-parity test (refactor-4-17-first-party-plugins.md §7
 * Phases 10 and 11).
 *
 * Each case is a request (`LLMParams`, less the model), the events
 * `streamGenerateContent?alt=sse` streams, and the JSON `generateContent`
 * answers, in Gemini's wire shapes. The runner replaces `fetch`: it records
 * every request the provider makes (URL, method, headers, body, whether a
 * signal bounds it) and answers it with the case's Server-Sent Events, cut
 * into byte chunks at awkward places (inside lines, inside multi-byte
 * characters), or with its JSON, or with an HTTP error. Whatever stands
 * between the provider and `fetch` (the `@google/genai` SDK before spec
 * Phase 11, the plugin's own client after) is exercised whole: request
 * building, the SSE reader, response shaping and errors.
 *
 * The outputs of the provider as it was on `@google/genai` 2.32.0 were
 * recorded into `__tests__/fixtures/plugins/google-stream/<case>.json` and
 * `google-models/<case>.json`. Changing a case here means recording the
 * fixtures again from code known to be right.
 */

import type { LLMParams, StreamChunk } from '@quilltap/plugin-sdk'

/** The model a case is sent to, unless it names its own: a non-thinking model. */
export const DEFAULT_GOOGLE_MODEL = 'gemini-2.0-flash'

/** The key every case sends. */
export const GOOGLE_TEST_KEY = 'test-google-key'

/** An HTTP error answer. */
export interface GoogleHttpError {
  status: number
  statusText: string
  contentType: string
  body: string
}

/** One request and its answers: the stream's events and `generateContent`'s JSON. */
export interface GoogleExchange {
  /**
   * The events the stream sends, each written `data: <json>\r\n\r\n`. An
   * entry `{ raw }` is written as it is; `{ throws, name? }` fails the body
   * there with an error of that message (and name).
   */
  chunks: unknown[]
  /** What `generateContent` answers. */
  response: unknown
  /** Answer the stream request with this HTTP error. */
  streamHttpError?: GoogleHttpError
  /** Answer the `generateContent` request with this HTTP error. */
  sendHttpError?: GoogleHttpError
  /** Fail the request itself: `fetch` rejects with an error of this message and name (in one half only, when `only` says). */
  fetchError?: { message: string; name: string; only?: 'stream' | 'send' }
}

export interface GoogleStreamCase extends GoogleExchange {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** The model, in place of `DEFAULT_GOOGLE_MODEL`. */
  model?: string
  /** Answers to a second and later request of the same call (a resumed generation). */
  later?: GoogleExchange[]
}

/** A request the provider made, as the server would read it. */
export interface RecordedGoogleRequest {
  url: string
  method: string
  /** Lower-cased names; the Quilltap User-Agent as `Quilltap/<version>`. */
  headers: Record<string, string>
  body: unknown
  hasSignal: boolean
}

/** What a provider call threw. */
export interface RecordedGoogleError {
  name: string
  message: string
  status?: number
}

/** One recorded half: the requests, and the output or the error. */
export interface RecordedGoogleHalf {
  requests: RecordedGoogleRequest[]
  chunks?: unknown[]
  response?: unknown
  error?: RecordedGoogleError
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
// Wire builders
// ---------------------------------------------------------------------------

type Json = Record<string, any>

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

function jsonError(status: number, statusText: string, code: string, message: string): GoogleHttpError {
  return {
    status,
    statusText,
    contentType: 'application/json; charset=UTF-8',
    body: JSON.stringify({ error: { code: status, message, status: code } }, null, 2),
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

  // Several text parts beside a thought part (and, answered, a call part):
  // the text is the non-thought text, joined.
  'mixed-parts': {
    model: 'gemini-2.5-flash',
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Hidden.', thought: true }, { text: 'Seen ' }, { text: 'twice.' }], {
        finishReason: 'STOP',
        usageMetadata: usage(18, 3),
      }),
    ],
    response: answer(
      [
        { text: 'Hidden.', thought: true },
        { text: 'Seen ' },
        { functionCall: { name: 'get_tide', args: { harbour: 'Gullhaven' } } },
        { text: 'twice.' },
      ],
      'STOP',
      usage(18, 3)
    ),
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

  // Built for #544 from Gemini's documented layout (not recorded from the
  // SDK): a Gemini 3 call, signed on its own part, in the first of three
  // chunks; the stream ends in an empty text part and the finish reason.
  'function-call-first-chunk-signed': {
    model: 'gemini-3-flash-preview',
    params: toolRequest,
    chunks: [
      chunk([{ functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWZpcnN0' }]),
      chunk([{ text: '' }]),
      chunk([{ text: '' }], { finishReason: 'STOP', usageMetadata: usage(60, 10) }),
    ],
    response: answer(
      [{ functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWZpcnN0' }],
      'STOP',
      usage(60, 10)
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

  // A thinking model with tools, and an earlier plain-text assistant turn
  // with no signature (a stored first message, another provider's reply):
  // the tools stay (#641).
  'thinking-unsigned-text-turn-keeps-tools': {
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

  // A thinking model with tools, and an earlier assistant turn replayed with
  // function calls but no signature: Gemini rejects that, so the tools are
  // dropped for the turn (#641).
  'thinking-unsigned-call-turn-disables-tools': {
    model: 'gemini-3-pro-preview',
    params: {
      messages: [
        { role: 'system', content: 'You are a patient lighthouse keeper.' },
        { role: 'user', content: 'When is high water at Gullhaven?' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_u1', type: 'function', function: { name: 'get_tide', arguments: '{"harbour":"Gullhaven"}' } }],
        },
        { role: 'tool', content: '{"high":"05:58"}', toolCallId: 'call_u1', name: 'get_tide' },
        { role: 'user', content: 'And at Saltmere?' },
      ],
      tools: [tideTool],
    },
    chunks: [chunk([{ text: 'Near seven.' }], { finishReason: 'STOP', usageMetadata: usage(70, 3) })],
    response: answer([{ text: 'Near seven.' }], 'STOP', usage(70, 3)),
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

  // Refused before anything streams: an HTTP error with Gemini's JSON body.
  'request-rejected': {
    params: { ...shortRequest, requestTimeoutMs: 1000 },
    chunks: [],
    response: answer([{ text: 'Never seen.' }], 'STOP', usage(18, 3)),
    streamHttpError: jsonError(429, 'Too Many Requests', 'RESOURCE_EXHAUSTED', 'Resource has been exhausted (e.g. check quota).'),
    sendHttpError: jsonError(400, 'Bad Request', 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.'),
  },

  // An HTTP error whose body is not JSON (a gateway's page).
  'request-rejected-not-json': {
    params: shortRequest,
    chunks: [],
    response: answer([{ text: 'Never seen.' }], 'STOP', usage(18, 3)),
    streamHttpError: { status: 503, statusText: 'Service Unavailable', contentType: 'text/html', body: '<html><body>Overloaded</body></html>' },
    sendHttpError: { status: 502, statusText: 'Bad Gateway', contentType: 'text/plain', body: 'upstream connect error' },
  },

  // The stream starts, then Gemini reports an error as an event.
  'stream-error-event': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The lamp ' }], { usageMetadata: { promptTokenCount: 18, totalTokenCount: 18 } }),
      { raw: 'data: {"error": {"code": 500, "message": "An internal error has occurred.", "status": "INTERNAL"}}\r\n\r\n' },
    ],
    response: answer([{ text: 'The lamp is trimmed.' }], 'STOP', usage(18, 4)),
  },

  // The connection closes inside an event.
  'stream-cut-mid-event': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The lamp ' }]),
      { raw: 'data: {"candidates": [{"content": {"parts": [{"text": "is trim' },
    ],
    response: answer([{ text: 'The lamp is trimmed.' }], 'STOP', usage(18, 4)),
  },

  // Events ended by a bare LF pair, and non-ASCII text cut across byte chunks.
  'lf-delimiters': {
    params: shortRequest,
    chunks: [
      { raw: `data: ${JSON.stringify(chunk([{ text: 'Dämmerung — ' }]))}\n\n` },
      { raw: `data: ${JSON.stringify(chunk([{ text: '灯台の時刻 🌊' }], { finishReason: 'STOP', usageMetadata: usage(18, 7) }))}\n\n` },
    ],
    response: answer([{ text: 'Dämmerung — 灯台の時刻 🌊' }], 'STOP', usage(18, 7)),
  },

  // Fields Gemini sends that the SDK did not keep (`finishMessage` is kept since), and a citation list under
  // the wire's name (`citationSources`), which the SDK renamed `citations`.
  'response-fields': {
    params: shortRequest,
    chunks: [
      {
        candidates: [
          {
            content: { parts: [{ text: 'Per the almanac.' }], role: 'model' },
            finishReason: 'STOP',
            finishMessage: 'Model generated a complete answer.',
            index: 0,
            avgLogprobs: -0.25,
            citationMetadata: { citationSources: [{ startIndex: 0, endIndex: 15, uri: 'https://example.com/almanac' }] },
            safetyRatings: null,
          },
        ],
        usageMetadata: usage(18, 4),
        modelVersion: 'scripted',
        responseId: 'resp-stream-1',
        modelStatus: { modelStage: 'STABLE' },
        serverTiming: 'unknown-field',
      },
    ],
    response: {
      candidates: [
        {
          content: { parts: [{ text: 'Per the almanac.' }], role: 'model' },
          finishReason: 'STOP',
          finishMessage: 'Model generated a complete answer.',
          index: 0,
          citationMetadata: { citationSources: [{ startIndex: 0, endIndex: 15, uri: 'https://example.com/almanac' }] },
        },
      ],
      usageMetadata: usage(18, 4),
      modelVersion: 'scripted',
      responseId: 'resp-send-1',
      serverTiming: 'unknown-field',
    },
  },

  // Only system messages: there is nothing to send, and no request is made.
  'no-contents': {
    params: { messages: [{ role: 'system', content: 'You are a patient lighthouse keeper.' }] },
    chunks: [],
    response: answer([{ text: 'Never seen.' }], 'STOP', usage(18, 3)),
  },

  // Gemini stops at its per-request limit and hands back a continuation
  // token; the SDK resumed with a second request.
  'continuation': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [
      {
        chunks: [chunk([{ text: 'and the second.' }], { finishReason: 'STOP', usageMetadata: usage(22, 4) })],
        response: answer([{ text: 'and the second.' }], 'STOP', usage(22, 4)),
      },
    ],
  },

  // Three requests: two continuation stops, then a call. Every request carries
  // the turn's budget and the tools; usage, safety ratings, citations and
  // grounding run across the hops.
  'continuation-two-hops': {
    model: 'gemini-3-pro-preview',
    params: { ...toolRequest, requestTimeoutMs: 60000 },
    chunks: [
      chunk([{ text: 'Two harbours.', thought: true }]),
      chunk([{ text: 'Gullhaven first, ', thoughtSignature: 'c2lnLWhvcC0x' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(60, 5, { thoughtsTokenCount: 12, cachedContentTokenCount: 40, cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 40 }] }),
        candidate: { continuationToken: 'dG9rLTE=', safetyRatings: [safetyRatings[0], safetyRatings[2]] },
      }),
    ],
    response: answer(
      [{ text: 'Two harbours.', thought: true }, { text: 'Gullhaven first, ', thoughtSignature: 'c2lnLWhvcC0x' }],
      'CONTINUATION',
      usage(60, 5, { thoughtsTokenCount: 12, cachedContentTokenCount: 40, cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 40 }] }),
      {
        continuationToken: 'dG9rLTE=',
        finishMessage: 'Paused.',
        tokenCount: 5,
        safetyRatings: [safetyRatings[0], safetyRatings[2]],
        citationMetadata: { citationSources: [{ startIndex: 0, endIndex: 5, uri: 'https://example.com/a' }] },
        groundingMetadata: {
          webSearchQueries: ['gullhaven tide'],
          groundingChunks: [{ web: { uri: 'https://example.com/a', title: 'A' } }],
          groundingSupports: [{ segment: { startIndex: 0, endIndex: 5, text: 'Gull' }, groundingChunkIndices: [0] }],
        },
      }
    ),
    later: [
      {
        chunks: [
          chunk([{ text: 'then Saltmere.' }], {
            finishReason: 'CONTINUATION',
            usageMetadata: usage(70, 3, { promptTokensDetails: [{ modality: 'TEXT', tokenCount: 60 }, { modality: 'IMAGE', tokenCount: 10 }] }),
            candidate: { continuationToken: 'dG9rLTI=', safetyRatings: [safetyRatings[1]] },
          }),
        ],
        response: answer(
          [{ text: 'then Saltmere.' }],
          'CONTINUATION',
          usage(70, 3, { promptTokensDetails: [{ modality: 'TEXT', tokenCount: 60 }, { modality: 'IMAGE', tokenCount: 10 }] }),
          {
            continuationToken: 'dG9rLTI=',
            tokenCount: 3,
            safetyRatings: [safetyRatings[1], { category: 'HARM_CATEGORY_HATE_SPEECH', probability: 'LOW' }],
            citationMetadata: { citationSources: [{ startIndex: 6, endIndex: 9, uri: 'https://example.com/b' }] },
            groundingMetadata: {
              webSearchQueries: ['saltmere tide'],
              groundingChunks: [{ web: { uri: 'https://example.com/b', title: 'B' } }],
              groundingSupports: [{ segment: { startIndex: 0, endIndex: 4, text: 'then' }, groundingChunkIndices: [0] }],
            },
          }
        ),
      },
      {
        chunks: [
          chunk([{ functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWhvcC0z' }], {
            finishReason: 'STOP',
            usageMetadata: usage(80, 6),
          }),
        ],
        response: answer(
          [{ functionCall: { name: 'get_tide', args: { harbour: 'Saltmere' } }, thoughtSignature: 'c2lnLWhvcC0z' }],
          'STOP',
          usage(80, 6),
          { tokenCount: 6 }
        ),
      },
    ],
  },

  // A checkpoint token arrives mid-stream with no finish reason, then the
  // connection drops: the stream resumes from the checkpoint. Answered, a
  // token with no finish reason resumes too.
  'continuation-checkpoint-then-drop': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'Trim the wick ' }], { usageMetadata: usage(18, 3), candidate: { continuationToken: 'Y2hlY2stMQ==' } }),
      chunk([{ text: 'and polish ' }]),
      { throws: 'terminated', name: 'TypeError' },
    ],
    response: answer([{ text: 'Trim the wick ' }], 'CONTINUATION', usage(18, 3), { continuationToken: 'Y2hlY2stMQ==' }),
    later: [
      {
        chunks: [chunk([{ text: 'the lens.' }], { finishReason: 'STOP', usageMetadata: usage(21, 3) })],
        response: {
          candidates: [{ content: { parts: [{ text: 'and polish the lens.' }], role: 'model' }, index: 0, finishReason: 'STOP' }],
          usageMetadata: usage(21, 5),
        },
      },
    ],
  },

  // The resumed request is refused: the error ends the call.
  'continuation-hop-rejected': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [
      {
        chunks: [],
        response: null,
        streamHttpError: jsonError(429, 'Too Many Requests', 'RESOURCE_EXHAUSTED', 'Resource has been exhausted (e.g. check quota).'),
        sendHttpError: jsonError(429, 'Too Many Requests', 'RESOURCE_EXHAUSTED', 'Resource has been exhausted (e.g. check quota).'),
      },
    ],
  },

  // The resumed stream cannot connect, then connects: it is retried from the
  // same token. Answered, the failed request ends the call.
  'continuation-hop-retried': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [
      { chunks: [], response: null, fetchError: { message: 'fetch failed', name: 'TypeError' } },
      {
        chunks: [chunk([{ text: 'and the second.' }], { finishReason: 'STOP', usageMetadata: usage(22, 4) })],
        response: answer([{ text: 'and the second.' }], 'STOP', usage(22, 4)),
      },
    ],
  },

  // The resumed stream keeps failing before it says anything: after three
  // retries from the same token the last failure ends the call.
  'continuation-gives-up': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [1, 2, 3, 4].map((n) => ({
      chunks: [{ throws: `connection reset ${n}`, name: 'TypeError' }],
      response: null,
      fetchError: { message: `fetch failed ${n}`, name: 'TypeError', ...(n === 1 ? { only: 'send' as const } : {}) },
    })),
  },

  // The resumed stream closes cleanly with nothing in it, again and again:
  // after three retries the call ends quietly with what it had. Answered, an
  // empty answer ends the resumption and loses the first answer's stop.
  'continuation-empty-hops': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [1, 2, 3, 4].map(() => ({ chunks: [], response: { candidates: [] } })),
  },

  // A resumed hop is aborted (the call's time limit) after a checkpoint: the
  // abort ends the call; nothing resumes it.
  'continuation-hop-aborted': {
    params: { ...shortRequest, requestTimeoutMs: 30000 },
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [
      {
        chunks: [
          chunk([{ text: 'and the ' }], { candidate: { continuationToken: 'bmV4dA==' } }),
          { throws: 'This operation was aborted', name: 'AbortError' },
        ],
        response: null,
        fetchError: { message: 'This operation was aborted', name: 'AbortError', only: 'send' },
      },
    ],
  },

  // Blocked on the resumed request: promptFeedback stops the resumption.
  'continuation-hop-blocked': {
    params: shortRequest,
    chunks: [
      chunk([{ text: 'The first half, ' }], {
        finishReason: 'CONTINUATION',
        usageMetadata: usage(18, 4),
        candidate: { continuationToken: 'Y29udGludWU=' },
      }),
    ],
    response: answer([{ text: 'The first half, ' }], 'CONTINUATION', usage(18, 4), { continuationToken: 'Y29udGludWU=' }),
    later: [
      {
        chunks: [{ promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 22, totalTokenCount: 22 } }],
        response: { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 22, totalTokenCount: 22 } },
      },
    ],
  },

  'empty-stream': {
    params: shortRequest,
    chunks: [],
    response: { candidates: [] },
  },
}

// ---------------------------------------------------------------------------
// Model lists (the key check and `getAvailableModels`)
// ---------------------------------------------------------------------------

/** The pages `GET models` answers, in order; an `{ httpError }` page fails that request. */
export interface GoogleModelListCase {
  pages: Array<Json | { httpError: GoogleHttpError }>
}

function model(name: string, methods: string[]): Json {
  return {
    name: `models/${name}`,
    version: '001',
    displayName: name,
    inputTokenLimit: 1048576,
    outputTokenLimit: 65536,
    supportedGenerationMethods: methods,
    thinking: name.includes('2.5') || name.includes('3'),
  }
}

export const GOOGLE_MODEL_LIST_CASES: Readonly<Record<string, GoogleModelListCase>> = {
  // Two pages; only generateContent models are listed.
  'two-pages': {
    pages: [
      {
        models: [
          model('gemini-2.5-flash', ['generateContent', 'countTokens', 'createCachedContent']),
          model('embedding-001', ['embedContent']),
          model('imagen-4.0-generate-001', ['predict']),
        ],
        nextPageToken: 'cGFnZS0y',
      },
      { models: [model('gemini-3-pro-preview', ['generateContent', 'countTokens'])] },
    ],
  },

  // The key is refused.
  refused: {
    pages: [{ httpError: jsonError(400, 'Bad Request', 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.') }],
  },

  // A key that lists nothing.
  empty: {
    pages: [{ models: [] }],
  },

  // The first page loads; the second fails.
  'second-page-fails': {
    pages: [
      { models: [model('gemini-2.5-flash', ['generateContent'])], nextPageToken: 'cGFnZS0y' },
      { httpError: { status: 500, statusText: 'Internal Server Error', contentType: 'text/plain', body: 'internal' } },
    ],
  },
}

export interface RecordedGoogleModelListCase {
  keyCheck: { requests: RecordedGoogleRequest[]; result: unknown }
  modelList: { requests: RecordedGoogleRequest[]; result: unknown }
}

// ---------------------------------------------------------------------------
// The fake `fetch`
// ---------------------------------------------------------------------------

function headersOf(init: Record<string, unknown> | undefined): Record<string, string> {
  const raw = init?.headers
  const entries: Array<[string, string]> =
    raw instanceof Headers
      ? [...raw.entries()]
      : Array.isArray(raw)
        ? (raw as Array<[string, string]>)
        : Object.entries((raw ?? {}) as Record<string, string>)
  const headers: Record<string, string> = {}
  for (const [name, value] of entries.sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))) {
    const key = name.toLowerCase()
    // The SDK named itself to Google here; the plugin's own client does not
    // claim to be the SDK. Nothing the server answers depends on it.
    if (key === 'x-goog-api-client') continue
    headers[key] = key === 'user-agent' && String(value).startsWith('Quilltap/') ? 'Quilltap/<version>' : String(value)
  }
  return headers
}

function recordRequest(input: unknown, init: Record<string, unknown> | undefined): RecordedGoogleRequest {
  const body = init?.body
  return {
    url: typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string })?.url ?? input),
    method: String(init?.method ?? 'GET'),
    headers: headersOf(init),
    body: typeof body === 'string' ? JSON.parse(body) : body === undefined || body === null ? null : String(body),
    hasSignal: init?.signal instanceof AbortSignal,
  }
}

/** Byte-chunk sizes, cycled, so lines and multi-byte characters are cut mid-way. */
const CUTS = [7, 13, 1, 29, 3, 64, 2, 41]

/** The SSE body of a list of events: in byte chunks, failing where a `throws` entry stands. */
function sseBody(events: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const pieces: Array<Uint8Array | Error> = []
  let pending = ''
  let cut = 0
  const flush = () => {
    const bytes = encoder.encode(pending)
    pending = ''
    for (let at = 0; at < bytes.length; ) {
      const size = CUTS[cut++ % CUTS.length]
      pieces.push(bytes.slice(at, at + size))
      at += size
    }
  }
  for (const event of events) {
    const scripted = event as { throws?: unknown; name?: unknown; raw?: unknown }
    if (typeof scripted.throws === 'string') {
      flush()
      const error = new Error(scripted.throws)
      if (typeof scripted.name === 'string') error.name = scripted.name
      pieces.push(error)
      break
    }
    pending += typeof scripted.raw === 'string' ? scripted.raw : `data: ${JSON.stringify(event)}\r\n\r\n`
  }
  flush()
  let next = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[next++]
      if (piece === undefined) controller.close()
      else if (piece instanceof Error) controller.error(piece)
      else controller.enqueue(piece)
    },
  })
}

function httpError(error: GoogleHttpError): Response {
  return new Response(error.body, {
    status: error.status,
    statusText: error.statusText,
    headers: { 'Content-Type': error.contentType },
  })
}

function streamAnswer(exchange: GoogleExchange): Response {
  return new Response(sseBody(exchange.chunks), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'X-Scripted': 'stream' },
  })
}

function sendAnswer(exchange: GoogleExchange): Response {
  return new Response(JSON.stringify(exchange.response), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Scripted': 'send' },
  })
}

function recordError(error: unknown): RecordedGoogleError {
  if (!(error instanceof Error)) return { name: typeof error, message: String(error) }
  const status = (error as { status?: unknown }).status
  return { name: error.name, message: error.message, ...(typeof status === 'number' ? { status } : {}) }
}

/**
 * Replace `global.fetch` for `run`: each request is recorded into `requests`
 * and answered by `respond(index)`; the real `fetch` is put back afterwards.
 */
async function withFakeFetch<T>(
  requests: RecordedGoogleRequest[],
  respond: (index: number) => Response | Promise<Response>,
  run: () => Promise<T>
): Promise<T> {
  const originalFetch = global.fetch
  global.fetch = (async (input: unknown, init?: Record<string, unknown>) => {
    requests.push(recordRequest(input, init))
    return respond(requests.length - 1)
  }) as unknown as typeof fetch
  try {
    return await run()
  } finally {
    global.fetch = originalFetch
  }
}

// ---------------------------------------------------------------------------
// The runners
// ---------------------------------------------------------------------------

/** The provider surface the runners drive. */
interface GoogleTextProvider {
  streamMessage(params: LLMParams, apiKey: string): AsyncIterable<StreamChunk>
  sendMessage(params: LLMParams, apiKey: string): Promise<unknown>
  validateApiKey(apiKey: string): Promise<boolean>
  getAvailableModels(apiKey: string): Promise<string[]>
}

function exchangeAt(testCase: GoogleStreamCase, index: number): GoogleExchange {
  const exchange = index === 0 ? testCase : testCase.later?.[index - 1]
  if (!exchange) throw new Error(`no answer scripted for request ${index + 1}`)
  return exchange
}

/** The answer to request `index` of one half: a failed request, an HTTP error, or the scripted body. */
function answerAt(testCase: GoogleStreamCase, index: number, half: 'stream' | 'send'): Promise<Response> {
  const exchange = exchangeAt(testCase, index)
  if (exchange.fetchError && (!exchange.fetchError.only || exchange.fetchError.only === half)) {
    const error = new TypeError(exchange.fetchError.message)
    error.name = exchange.fetchError.name
    return Promise.reject(error)
  }
  const httpFailure = half === 'stream' ? exchange.streamHttpError : exchange.sendHttpError
  if (httpFailure) return Promise.resolve(httpError(httpFailure))
  return Promise.resolve(half === 'stream' ? streamAnswer(exchange) : sendAnswer(exchange))
}

/** Send one case through the provider, streaming and not, and record both. */
export async function runGoogleStreamCase(
  provider: unknown,
  testCase: GoogleStreamCase
): Promise<RecordedGoogleCase & { model: string }> {
  const google = provider as GoogleTextProvider
  const model = testCase.model ?? DEFAULT_GOOGLE_MODEL
  const params = { ...testCase.params, model } as LLMParams

  const stream: RecordedGoogleHalf = { requests: [] }
  const chunks: StreamChunk[] = []
  await withFakeFetch(
    stream.requests,
    (index) => answerAt(testCase, index, 'stream'),
    async () => {
      try {
        for await (const chunk of google.streamMessage(params, GOOGLE_TEST_KEY)) chunks.push(chunk)
      } catch (error) {
        stream.error = recordError(error)
      }
    }
  )
  stream.chunks = plain(chunks) as unknown[]

  const send: RecordedGoogleHalf = { requests: [] }
  await withFakeFetch(
    send.requests,
    (index) => answerAt(testCase, index, 'send'),
    async () => {
      try {
        send.response = plain(await google.sendMessage(params, GOOGLE_TEST_KEY))
      } catch (error) {
        send.error = recordError(error)
      }
    }
  )

  return { model, stream, send }
}

/** Run the key check and the model list over one case's pages, and record both. */
export async function runGoogleModelListCase(
  provider: unknown,
  testCase: GoogleModelListCase
): Promise<RecordedGoogleModelListCase> {
  const google = provider as GoogleTextProvider
  const respond = (index: number): Response => {
    const page = testCase.pages[index]
    if (!page) throw new Error(`no page scripted for request ${index + 1}`)
    if ('httpError' in page) return httpError(page.httpError as GoogleHttpError)
    return new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json; charset=UTF-8' } })
  }
  const keyCheck = { requests: [] as RecordedGoogleRequest[], result: undefined as unknown }
  keyCheck.result = await withFakeFetch(keyCheck.requests, respond, () => google.validateApiKey(GOOGLE_TEST_KEY))
  const modelList = { requests: [] as RecordedGoogleRequest[], result: undefined as unknown }
  modelList.result = await withFakeFetch(modelList.requests, respond, () => google.getAvailableModels(GOOGLE_TEST_KEY))
  return { keyCheck, modelList }
}
