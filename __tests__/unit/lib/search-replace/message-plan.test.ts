/**
 * Which chat messages a replace may rewrite: one rule for the preview and the
 * write. Spoken lines and staff lines are separate classes; a tool record is
 * never prose.
 */

import { messageReplaceClass, planMessageReplacement } from '@/lib/search-replace/message-plan';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import type { ChatEvent } from '@/lib/schemas/types';

const NOW = '2026-12-04T10:00:00.000Z';
const matcher = createTextMatcher('Old Town', 'New Town');

function message(overrides: Record<string, unknown>): ChatEvent {
  return {
    type: 'message',
    id: '00000000-0000-4000-8000-000000000001',
    role: 'ASSISTANT',
    content: 'We met in Old Town.',
    createdAt: NOW,
    ...overrides,
  } as unknown as ChatEvent;
}

describe('messageReplaceClass', () => {
  it('sorts a spoken line from a staff line', () => {
    expect(messageReplaceClass(message({ role: 'USER' }))).toBe('spoken');
    expect(messageReplaceClass(message({ role: 'ASSISTANT' }))).toBe('spoken');
    expect(messageReplaceClass(message({ systemSender: 'host' }))).toBe('staff');
  });

  it('leaves tool records, system rows and non-message events alone', () => {
    expect(messageReplaceClass(message({ role: 'TOOL' }))).toBeNull();
    expect(messageReplaceClass(message({ role: 'SYSTEM' }))).toBeNull();
    expect(
      messageReplaceClass({ type: 'context-summary', id: 'x', context: 'Old Town', createdAt: NOW } as unknown as ChatEvent),
    ).toBeNull();
  });
});

describe('planMessageReplacement', () => {
  it('rewrites a spoken line', () => {
    expect(planMessageReplacement(message({}), matcher, ['spoken', 'staff'], 1)).toEqual({
      messageId: '00000000-0000-4000-8000-000000000001',
      class: 'spoken',
      patch: { content: 'We met in New Town.' },
      occurrences: 1,
      excerpts: [{ before: 'We met in ', match: 'Old Town', after: '.' }],
    });
  });

  it('rewrites a staff line together with its persona-free twin', () => {
    const plan = planMessageReplacement(
      message({ systemSender: 'host', content: 'Old Town, they say!', opaqueContent: 'Location: Old Town' }),
      matcher,
    );
    expect(plan?.class).toBe('staff');
    expect(plan?.patch).toEqual({ content: 'New Town, they say!', opaqueContent: 'Location: New Town' });
    expect(plan?.occurrences).toBe(2);
  });

  it('skips a class that is not wanted', () => {
    expect(planMessageReplacement(message({ systemSender: 'host' }), matcher, ['spoken'])).toBeNull();
    expect(planMessageReplacement(message({}), matcher, ['staff'])).toBeNull();
  });

  it('never plans a rewrite of a tool record', () => {
    const tool = message({ role: 'TOOL', content: '{"tool":"doc_read","result":"Old Town"}' });
    expect(planMessageReplacement(tool, matcher)).toBeNull();
  });

  it('answers null when the term is absent', () => {
    expect(planMessageReplacement(message({ content: 'Elsewhere.' }), matcher)).toBeNull();
  });
});
