/**
 * @jest-environment node
 *
 * Google's streamed function calls and thought signatures, as the host reads
 * them (#544, #545; refactor-4-17-first-party-plugins.md §6 Phase 13).
 *
 * The host takes a turn's tool calls from the final chunk's `rawResponse`
 * (the plugin's derived `parseToolCalls`) and its thought signature from the
 * chunk's `thoughtSignature`. Gemini puts a call's signature on the part that
 * carries the call (the first call part when there are several), and may send
 * the call on any chunk of the stream. A replayed call turn must carry the
 * signature back on the call part it came from.
 */

import type { StreamChunk } from '@quilltap/plugin-sdk'
import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'
import { plugin as google } from '@/plugins/dist/qtap-plugin-google/index'
import { GOOGLE_STREAM_CASES, runGoogleStreamCase } from '../../helpers/google-stream-cases'

function finalChunk(chunks: unknown[] | undefined): StreamChunk {
  const last = (chunks ?? [])[(chunks ?? []).length - 1] as StreamChunk | undefined
  if (!last?.done) throw new Error('the stream gave no final chunk')
  return last
}

function hostToolCalls(rawResponse: unknown) {
  return google.text!.tools!.parseToolCalls!(rawResponse)
}

describe('#544: a function call on an earlier chunk reaches the host', () => {
  it('a call in the first of three chunks', async () => {
    const { stream } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES['function-call-first-chunk-signed'])
    const last = finalChunk(stream.chunks)
    expect(hostToolCalls(last.rawResponse)).toEqual([{ name: 'get_tide', arguments: { harbour: 'Saltmere' } }])
    expect(last.thoughtSignature).toBe('c2lnLWZpcnN0')
  })

  it('a call in a middle chunk', async () => {
    const { stream } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES['function-call-early-chunk'])
    expect(hostToolCalls(finalChunk(stream.chunks).rawResponse)).toEqual([
      { name: 'get_tide', arguments: { harbour: 'Gullhaven' } },
    ])
  })

  it('calls on the last chunk are given once, in order', async () => {
    const { stream } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES['function-call'])
    expect(hostToolCalls(finalChunk(stream.chunks).rawResponse)).toEqual([
      { name: 'get_tide', arguments: { harbour: 'Gullhaven' } },
      { name: 'get_tide', arguments: { harbour: 'Saltmere' } },
    ])
  })
})

describe('#545: the signature is read from the part that carries it', () => {
  it('a signed call after a text part, streamed and sent', async () => {
    const { stream, send } = await runGoogleStreamCase(
      new GoogleProvider(),
      GOOGLE_STREAM_CASES['function-call-signature-after-text']
    )
    expect(finalChunk(stream.chunks).thoughtSignature).toBe('c2lnLWxhdGU=')
    expect((send.response as { thoughtSignature?: string }).thoughtSignature).toBe('c2lnLWxhdGU=')
  })

  it('a signed call after a thought part, sent', async () => {
    const { send } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES['function-call'])
    expect((send.response as { thoughtSignature?: string }).thoughtSignature).toBe('c2lnLWZjLWI=')
  })

  it('a replayed call turn carries its signature on the first call part, not the text', async () => {
    const { stream } = await runGoogleStreamCase(new GoogleProvider(), GOOGLE_STREAM_CASES['tool-loop'])
    const body = stream.requests[0].body as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> }
    const callTurns = body.contents.filter((c) => c.role === 'model' && c.parts.some((p) => p.functionCall))
    expect(callTurns).toHaveLength(2)

    const [first, second] = callTurns
    expect(first.parts[0]).toEqual({ text: 'Looking both up.' })
    expect(first.parts[1]).toMatchObject({ functionCall: { name: 'get_tide' }, thoughtSignature: 'c2lnLWxvb3A=' })
    expect(first.parts.slice(2).some((p) => 'thoughtSignature' in p)).toBe(false)

    // A call turn with no prose still carries its signature.
    expect(second.parts).toEqual([
      { functionCall: { name: 'ring_bell', args: {} }, thoughtSignature: 'c2lnLWVtcHR5LXR1cm4=' },
    ])
  })
})
