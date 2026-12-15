/**
 * A seat with no selected prompt starts from the character's default, resolved
 * through `resolveDefaultSystemPrompt` (column, then flag, then first) — never
 * the first prompt flagged `isDefault`, which a hand-edited Prompts/ folder can
 * set on a different file than the column names (#676).
 */

import { describe, expect, it } from '@jest/globals'

import { buildIdentityStack } from '@/lib/chat/context/system-prompt-builder'
import type { Character } from '@/lib/schemas/types'

const at = '2025-01-01T00:00:00.000Z'

const character = {
  id: 'char-odile',
  name: 'Odile Marchetti',
  defaultSystemPromptId: 'casual',
  systemPrompts: [
    { id: 'formal', name: 'Formal', content: 'FORMAL-VOICE', isDefault: true, createdAt: at, updatedAt: at },
    { id: 'casual', name: 'Casual', content: 'CASUAL-VOICE', isDefault: false, createdAt: at, updatedAt: at },
  ],
  scenarios: [],
  createdAt: at,
  updatedAt: at,
} as unknown as Character

describe('buildIdentityStack default system prompt', () => {
  it('uses the column-named default when no prompt is selected', () => {
    const stack = buildIdentityStack({ character, selectedSystemPromptId: null })
    expect(stack).toContain('CASUAL-VOICE')
    expect(stack).not.toContain('FORMAL-VOICE')
  })

  it('uses the column-named default when the selected prompt is gone', () => {
    const stack = buildIdentityStack({ character, selectedSystemPromptId: 'deleted' })
    expect(stack).toContain('CASUAL-VOICE')
    expect(stack).not.toContain('FORMAL-VOICE')
  })

  it('still honours an explicit selection', () => {
    const stack = buildIdentityStack({ character, selectedSystemPromptId: 'formal' })
    expect(stack).toContain('FORMAL-VOICE')
    expect(stack).not.toContain('CASUAL-VOICE')
  })
})
