/**
 * The chat schema is declared once.
 *
 * `ChatMetadataSchema` is `ChatMetadataBaseSchema` refined to require a
 * participant, and `ChatParticipantSchema` is `ChatParticipantBaseSchema`.
 * Until 4.17 each was typed out twice, field for field, so every new chat
 * column had to be written in two places. These assertions fail if a second
 * declaration comes back.
 *
 * Zod 4's `.refine` clones the schema, and the clone carries its own copy of
 * the `.shape` record, so `ChatMetadataSchema.shape` is not the base's object.
 * The field schemas inside it are the base's own instances, though, and a
 * separately written `z.object({ … })` builds new ones (`title: z.string()`
 * and the rest), so per-field identity is the test.
 */

import { describe, it, expect } from '@jest/globals';
import {
  ChatMetadataSchema,
  ChatMetadataBaseSchema,
  ChatParticipantSchema,
  ChatParticipantBaseSchema,
} from '@/lib/schemas/chat.types';

const NOW = '2026-12-09T12:00:00.000Z';

function participant() {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    type: 'CHARACTER' as const,
    characterId: '22222222-2222-4222-8222-222222222222',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function chat(participants: unknown[]) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    userId: '44444444-4444-4444-8444-444444444444',
    participants,
    title: 'A quiet evening at the lighthouse',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('one chat schema', () => {
  it('ChatMetadataSchema\'s fields are the base schema\'s own field schemas', () => {
    const refined = ChatMetadataSchema.shape;
    const base = ChatMetadataBaseSchema.shape;
    expect(Object.keys(refined)).toEqual(Object.keys(base));
    for (const key of Object.keys(base) as Array<keyof typeof base>) {
      expect({ key, same: refined[key] === base[key] }).toEqual({ key, same: true });
    }
  });

  it('ChatParticipantSchema is ChatParticipantBaseSchema', () => {
    expect(ChatParticipantSchema).toBe(ChatParticipantBaseSchema);
  });

  it('ChatMetadataSchema refuses a chat with no participants', () => {
    const result = ChatMetadataSchema.safeParse(chat([]));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.message)).toContain(
        'Chat must have at least one participant',
      );
    }
  });

  it('ChatMetadataBaseSchema accepts a chat with no participants', () => {
    expect(ChatMetadataBaseSchema.safeParse(chat([])).success).toBe(true);
  });

  it('ChatMetadataSchema accepts a chat with one participant', () => {
    expect(ChatMetadataSchema.safeParse(chat([participant()])).success).toBe(true);
  });
});
