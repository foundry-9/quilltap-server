/**
 * @jest-environment node
 *
 * The Google (Gemini) text provider streams, answers and asks exactly as it
 * did before it moved onto the plugin SDK
 * (refactor-4-17-first-party-plugins.md §7 Phase 10).
 *
 * Every case in `__tests__/helpers/google-stream-cases.ts` was sent through
 * `GoogleProvider.streamMessage` and `sendMessage` over a fake `GoogleGenAI`
 * before the move, and what the provider asked for (every client it made: the
 * key, the timeout, whether the User-Agent is Quilltap's; every
 * `generateContent` / `generateContentStream` argument) and what it gave the
 * host (every stream chunk, in order, and the response or the error) recorded
 * in `__tests__/fixtures/plugins/google-stream/<case>.json`. The provider must
 * give the same, compared after a JSON round trip (a key whose value is
 * `undefined` is the same as no key, to every reader of a chunk).
 *
 * There is no intended difference: every case must match exactly.
 *
 * The same fixtures serve spec Phase 11, which replaces `@google/genai` with
 * `fetch`: the cases cover streamed text, streamed thought parts, function
 * calls, a safety block and usage in Gemini's wire shapes, and the fake gives
 * each response the SDK's `text` and `functionCalls` getters, kept out of the
 * JSON the provider passes on, as the SDK's own are.
 */

import fs from 'node:fs'
import path from 'node:path'

jest.mock('@google/genai', () => {
  const GoogleGenAI = jest.fn()
  return { __esModule: true, GoogleGenAI }
})

import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  DEFAULT_GOOGLE_MODEL,
  GOOGLE_STREAM_CASES,
  plain,
  runGoogleStreamCase,
  type GoogleAnswers,
  type GoogleTrace,
  type RecordedGoogleCase,
} from '../../helpers/google-stream-cases'

// The root cannot type-import the SDK (it lives in the plugin's node_modules).
const MockGoogleGenAI = (jest.requireMock('@google/genai') as { GoogleGenAI: jest.Mock }).GoogleGenAI

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/google-stream')

interface Fixture extends RecordedGoogleCase {
  provider: 'google'
  case: string
  model: string
}

function fixture(name: string): Fixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf-8')) as Fixture
}

/** Make the fake SDK answer the next calls as given; returns what it saw. */
function answer(answers: GoogleAnswers): () => GoogleTrace {
  const trace: GoogleTrace = { clients: [], calls: [] }
  MockGoogleGenAI.mockImplementation((options: Record<string, unknown>) => {
    trace.clients.push(options)
    return {
      models: {
        generateContentStream: jest.fn(async (args: unknown) => {
          trace.calls.push({ method: 'generateContentStream', args: plain(args) })
          return answers.stream()
        }),
        generateContent: jest.fn(async (args: unknown) => {
          trace.calls.push({ method: 'generateContent', args: plain(args) })
          return answers.send()
        }),
        countTokens: jest.fn(),
        list: jest.fn(),
      },
    }
  })
  return () => trace
}

const CASE_NAMES = Object.keys(GOOGLE_STREAM_CASES)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('every case has a recorded fixture', () => {
  it('and no fixture without a case', () => {
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(CASE_NAMES.map((c) => `${c}.json`).sort())
  })
})

describe('google', () => {
  it.each(CASE_NAMES.map((c) => [c]))('streams, answers and asks as recorded: %s', async (name) => {
    const recorded = fixture(name)
    expect(recorded.provider).toBe('google')
    expect(recorded.case).toBe(name)
    expect(recorded.model).toBe(GOOGLE_STREAM_CASES[name].model ?? DEFAULT_GOOGLE_MODEL)
    const { stream, send } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES[name], answer)
    expect({ stream, send }).toEqual({ stream: recorded.stream, send: recorded.send })
  })
})
