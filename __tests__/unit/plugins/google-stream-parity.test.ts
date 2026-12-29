/**
 * The Google (Gemini) text provider asks, streams and answers on `fetch`
 * exactly as it did on `@google/genai` (refactor-4-17-first-party-plugins.md
 * §5.10, §7 Phase 11).
 *
 * Every case in `__tests__/helpers/google-stream-cases.ts` is a Gemini
 * exchange written as the bytes the HTTP API sends: Server-Sent Events from
 * `streamGenerateContent?alt=sse` (cut into byte chunks at awkward places),
 * JSON from `generateContent`, pages from `models`, and HTTP errors. Before
 * the SDK was removed, each was sent through `GoogleProvider` running on
 * `@google/genai` 2.32.0 over a fake `fetch`, and what the provider put on
 * the wire (URL, method, headers, body, whether a signal bounds it) and gave
 * the host (every stream chunk in order, the response, the error's name,
 * message and status; the key check's answer and the model list) was
 * recorded in `__tests__/fixtures/plugins/google-stream/<case>.json` and
 * `google-models/<case>.json`. The provider must do the same, compared after
 * a JSON round trip (a key whose value is `undefined` is no key).
 *
 * The five paths the spec names are among the cases: streamed text
 * (`plain-text`, `lf-delimiters`), streamed thought parts (the `thinking-*`
 * cases), function calls (`function-call*`, `tool-loop`, `tool-schemas`), a
 * safety block (`safety-finish`, `prompt-blocked*`) and usage
 * (`cache-usage*`, `no-usage`).
 *
 * The recordings leave out one request header: `x-goog-api-client`, where the
 * SDK named itself. There is no other difference: every case must match
 * exactly, the `continuation*` cases included. Gemini can stop a generation
 * at its per-request limit with a `continuationToken`; the SDK resumed it
 * with further requests and joined the answers, and the plugin's client does
 * the same (owner, 2026-12-08: port continuation). Those cases were recorded
 * under plain Node, not Jest: the SDK merged answers only when they were
 * plain objects of its own realm, which a Jest sandbox is not.
 *
 * Google bugs #544 (a function call on an earlier streamed chunk is lost) and
 * #545 (the thought signature is read from the wrong part) were recorded as
 * they were and fixed in spec Phase 13, which re-recorded the cases they
 * change from the fixed provider: `function-call`, `function-call-early-chunk`,
 * `function-call-signature-after-text`, `tool-loop`, `thinking-2-5` and
 * `continuation-two-hops`, with `function-call-first-chunk-signed` built (not
 * recorded) from Gemini's documented layout. Phase 13 (#629) also took the
 * retired Imagen names out of the chat model list's fallback, and #1086 took
 * the fallback out: the `empty`, `refused` and `second-page-fails` model-list
 * cases now answer an empty list.
 * `response-fields` gained `finishMessage` when the client began to keep it,
 * because the host reads the name of a malformed call from it.
 * `tool-schemas` was re-recorded the same way for #1081, which sends the shape
 * of an optional or union parameter; only its tool declarations changed.
 */

import fs from 'node:fs'
import path from 'node:path'

import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  DEFAULT_GOOGLE_MODEL,
  GOOGLE_MODEL_LIST_CASES,
  GOOGLE_STREAM_CASES,
  runGoogleModelListCase,
  runGoogleStreamCase,
  type RecordedGoogleCase,
  type RecordedGoogleModelListCase,
} from '../../helpers/google-stream-cases'
import { withThinkingBlocks } from '../../helpers/with-thinking-blocks'

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/google-stream')
const MODEL_FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/google-models')

interface Fixture extends RecordedGoogleCase {
  provider: 'google'
  case: string
  model: string
}

interface ModelFixture extends RecordedGoogleModelListCase {
  provider: 'google'
  case: string
}

function read<T>(dir: string, name: string): T {
  return JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf-8')) as T
}

const CASE_NAMES = Object.keys(GOOGLE_STREAM_CASES)
const MODEL_CASE_NAMES = Object.keys(GOOGLE_MODEL_LIST_CASES)

describe('every case has a recorded fixture', () => {
  it('and no fixture without a case', () => {
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(CASE_NAMES.map((c) => `${c}.json`).sort())
    expect(fs.readdirSync(MODEL_FIXTURES).sort()).toEqual(MODEL_CASE_NAMES.map((c) => `${c}.json`).sort())
  })

  it('covers the five paths the spec names, and continuation', () => {
    for (const name of [
      'continuation',
      'continuation-two-hops',
      'plain-text',
      'thinking-2-5',
      'thinking-3',
      'function-call',
      'tool-loop',
      'safety-finish',
      'prompt-blocked',
      'cache-usage',
      'no-usage',
    ]) {
      expect(CASE_NAMES).toContain(name)
    }
  })
})

describe('google on fetch', () => {
  it.each(CASE_NAMES.map((c) => [c]))(
    'asks, streams and answers as recorded: %s',
    async (name) => {
      const recorded = read<Fixture>(FIXTURES, name)
      expect(recorded.provider).toBe('google')
      expect(recorded.case).toBe(name)
      expect(recorded.model).toBe(GOOGLE_STREAM_CASES[name].model ?? DEFAULT_GOOGLE_MODEL)
      const { stream, send } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES[name])
      expect({ stream, send }).toEqual({ stream: recorded.stream, send: recorded.send })
    }
  )

  it.each(MODEL_CASE_NAMES.map((c) => [c]))('checks the key and lists models as recorded: %s', async (name) => {
    const recorded = read<ModelFixture>(MODEL_FIXTURES, name)
    expect(recorded.case).toBe(name)
    const { keyCheck, modelList } = await runGoogleModelListCase(new GoogleProvider(), GOOGLE_MODEL_LIST_CASES[name])
    expect({ keyCheck, modelList }).toEqual({ keyCheck: recorded.keyCheck, modelList: recorded.modelList })
  })
})

describe('thinking blocks on a tool-call turn (#548)', () => {
  it('change nothing Google sends or gives', async () => {
    const recorded = read<Fixture>(FIXTURES, 'tool-loop')
    const { stream, send } = await runGoogleStreamCase(new GoogleProvider(), withThinkingBlocks(GOOGLE_STREAM_CASES['tool-loop']))
    expect({ stream, send }).toEqual({ stream: recorded.stream, send: recorded.send })
  })
})

describe('thinking models and unsigned assistant turns (#641)', () => {
  const sentTools = async (name: string): Promise<unknown[]> => {
    const { stream, send } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES[name])
    return [stream, send].map((side) => (side.requests[0].body as Record<string, any>).tools)
  }

  it('keeps the tools when an earlier plain-text assistant turn has no signature', async () => {
    for (const tools of await sentTools('thinking-unsigned-text-turn-keeps-tools')) {
      expect(tools).toBeDefined()
    }
  })

  it('withholds the tools when a replayed function-call turn has no signature', async () => {
    for (const tools of await sentTools('thinking-unsigned-call-turn-disables-tools')) {
      expect(tools).toBeUndefined()
    }
  })
})
