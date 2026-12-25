/**
 * Calliope's transcript: which rows are tools, what each is called, a
 * message's attachments, and the words for asking again.
 */

import { askAgainText, attachmentViews, toolLine, toolRowOf } from '@/lib/ui/theme-editor/calliope-transcript'

const message = (role: string, content: string) => ({ role, content }) as never

describe('toolRowOf', () => {
  it('reads a stored tool message', () => {
    expect(toolRowOf(message('TOOL', '{"toolName":"theme_propose","success":true}'))).toEqual({
      toolName: 'theme_propose',
      success: true,
    })
    expect(toolRowOf(message('TOOL', '{"toolName":"x","success":"yes"}'))).toEqual({ toolName: 'x', success: false })
  })

  it.each([
    ['ASSISTANT', '{"toolName":"x"}'],
    ['TOOL', ''],
    ['TOOL', 'not json'],
    ['TOOL', 'null'],
    ['TOOL', '{"toolName":3}'],
  ])('is null for a %s message holding %p', (role, content) => {
    expect(toolRowOf(message(role, content))).toBeNull()
  })
})

describe('toolLine', () => {
  it('names her tools, and an unknown one by itself', () => {
    expect(toolLine({ toolName: 'theme_read_draft', success: true })).toBe('Read the draft')
    expect(toolLine({ toolName: 'theme_propose', success: true })).toBe('Set down a proposal')
    expect(toolLine({ toolName: 'mystery', success: false })).toBe('mystery')
  })

  it('says a failed proposal was mended, and nothing for the closing call', () => {
    expect(toolLine({ toolName: 'theme_propose', success: false })).toBe(
      'A proposal did not pass her checks; she mended it',
    )
    expect(toolLine({ toolName: 'submit_final_response', success: true })).toBe('')
  })
})

describe('attachmentViews', () => {
  it('keeps only the attachments the route resolved', () => {
    const view = { id: 'f' }
    expect(attachmentViews({ attachments: ['bare-id', null, view] } as never)).toEqual([view])
    expect(attachmentViews({} as never)).toEqual([])
  })
})

describe('askAgainText', () => {
  it('quotes the proposal and why it is stale', () => {
    expect(askAgainText({ title: 'Dusk', staleReason: 'the accent moved' } as never)).toBe(
      'Your proposal "Dusk" no longer applies to the draft as it is now (the accent moved). Please read the draft again and propose it afresh.',
    )
    expect(askAgainText({ title: 'Dusk' } as never)).toContain('(it has changed)')
  })
})
