/** Which tools a message may name, and what it says when it may not (S10.P9). */

import { PathResolutionError } from '@/lib/doc-edit/path-resolver'
import { offeredTools, offerWithinCeiling, OPERATOR_TOOL_OFFER } from '@/lib/tools/effects'
import { adviceOf, firstToolHint, toolHint } from '@/lib/tools/tool-hint'

const LISTING = offeredTools(['doc_list_files'])
const PAIRS = [['doc_list_files', ' A.'], ['list_documents', ' B.']] as const

it('says the sentence only when the tool is on the offer', () => {
  expect(toolHint(LISTING, 'doc_list_files', ' Use it.')).toBe(' Use it.')
  expect(toolHint(OPERATOR_TOOL_OFFER, 'doc_list_files', ' Use it.')).toBe(' Use it.')
  expect(toolHint(offeredTools([]), 'doc_list_files', ' Use it.')).toBe('')
  expect(toolHint(undefined, 'doc_list_files', ' Use it.')).toBe('')
})

it('says the first of several whose tool is on the offer', () => {
  expect(firstToolHint(offeredTools(['list_documents', 'doc_list_files']), PAIRS)).toBe(' A.')
  expect(firstToolHint(offeredTools(['list_documents']), PAIRS)).toBe(' B.')
  expect(firstToolHint(offeredTools(['keep_image']), PAIRS)).toBe('')
  expect(firstToolHint(undefined, PAIRS)).toBe('')
})

it('takes the advice of a path that did not resolve, and of no other error', () => {
  const error = new PathResolutionError('No.', 'ACCESS_DENIED', false, [
    { tool: 'doc_list_files', sentence: 'A.' }, { tool: 'list_documents', sentence: 'B.' },
  ])
  expect(adviceOf(error, LISTING)).toBe(' A.')
  expect(adviceOf(error, offeredTools(['list_documents']))).toBe(' B.')
  expect(adviceOf(error, undefined)).toBe('')
  expect(adviceOf(new PathResolutionError('No.', 'NOT_FOUND'), LISTING)).toBe('')
  expect(adviceOf(Object.assign(new Error('No.'), { advice: error.advice }), LISTING)).toBe('')
})

describe('offerWithinCeiling', () => {
  const names = (offer: ReturnType<typeof offerWithinCeiling>) => (offer?.kind === 'offered' ? [...offer.names] : offer?.kind)

  it('leaves out what the ceiling takes off the list, and keeps a tool that has a use below it', () => {
    const offer = offeredTools(['doc_read_file', 'doc_write_file', 'doc_delete_file', 'state'])
    expect(names(offerWithinCeiling(offer, 'write'))).toEqual(['doc_read_file', 'doc_write_file', 'state'])
    expect(names(offerWithinCeiling(offer, 'none'))).toEqual([])
    expect(offerWithinCeiling(offer, undefined)).toBe(offer)
  })

  it('leaves an operator\'s run and a missing offer as they are', () => {
    expect(names(offerWithinCeiling(OPERATOR_TOOL_OFFER, 'read'))).toBe('operator')
    expect(offerWithinCeiling(undefined, 'read')).toBeUndefined()
  })
})
