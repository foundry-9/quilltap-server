/**
 * Unit tests for the surface-level identity card used to tell one character
 * who is addressing them (e.g. Carina answerer attribution), drawn from the
 * character as the viewer meets them (the outward door).
 */

import {
  buildOutwardIdentityCard,
  NO_PUBLIC_IDENTITY_FALLBACK,
} from '@/lib/chat/context/system-prompt-builder';
import { buildOutwardCast, outwardOf, ROOM_VIEWER, seatViewer } from '@/lib/characters/outward';
import { buildDisguiseLedger } from '@/lib/disguises/ledger';
import type { Character, ChatParticipantBase } from '@/lib/schemas/types';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';

/** The card as the room meets an undisguised character. */
function buildPublicIdentityCard(character: Character, userName?: string | null): string {
  return buildOutwardIdentityCard(outwardOf(character, ROOM_VIEWER), userName);
}

function makeCharacter(overrides: Partial<Character>): Character {
  return {
    id: 'char-1',
    name: 'Abigail',
    aliases: [],
    ...overrides,
  } as unknown as Character;
}

describe('buildOutwardIdentityCard', () => {
  it('surfaces name, title, pronouns, aliases, and the identity field', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({
        name: 'Charlie',
        title: 'the captain',
        pronouns: { subject: 'he', object: 'him', possessive: 'his' },
        aliases: ['Charles', 'Cap'],
        identity: 'Master of The Covenant; a familiar voice on the bridge.',
      }),
    );

    expect(card).toContain('**Charlie**');
    expect(card).toContain('Title: the captain');
    expect(card).toContain('Pronouns: he/him/his');
    expect(card).toContain('Also known as: Charles, Cap');
    expect(card).toContain('Master of The Covenant; a familiar voice on the bridge.');
  });

  it('never leaks the private personality or manifesto vantage points', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({
        name: 'Charlie',
        identity: 'A man of few words.',
        personality: 'SECRET-INTERNAL-DRIVE',
        manifesto: 'SECRET-AXIOM',
      }),
    );

    expect(card).not.toContain('SECRET-INTERNAL-DRIVE');
    expect(card).not.toContain('SECRET-AXIOM');
  });

  it('falls back to description when no identity is recorded', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({
        name: 'Charlie',
        identity: null,
        description: 'Speaks slowly and watches the dials.',
      }),
    );

    expect(card).toContain('Speaks slowly and watches the dials.');
    expect(card).not.toContain(NO_PUBLIC_IDENTITY_FALLBACK);
  });

  it('falls back to the standard placeholder when neither identity nor description is set', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({ name: 'Charlie', identity: null, description: null }),
    );

    expect(card).toContain('**Charlie**');
    expect(card).toContain(NO_PUBLIC_IDENTITY_FALLBACK);
  });

  it('omits optional rows that are absent rather than emitting empty labels', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({ name: 'Charlie', title: null, pronouns: null, aliases: [], identity: 'Quiet.' }),
    );

    expect(card).not.toContain('Title:');
    expect(card).not.toContain('Pronouns:');
    expect(card).not.toContain('Also known as:');
  });

  it('resolves {{char}} to the card subject and {{user}} to the supplied name', () => {
    const card = buildPublicIdentityCard(
      makeCharacter({ name: 'Charlie', identity: 'I am {{char}}, and I serve {{user}}.' }),
      'Friday',
    );

    expect(card).toContain('I am Charlie, and I serve Friday.');
  });
});

describe('the title on the outward face', () => {
  const wearer = makeCharacter({ id: 'char-w', name: 'Mara', title: 'the harbourmaster', identity: 'Keeps the ledgers.' });
  const participants = [
    { id: 'seat-w', type: 'CHARACTER', characterId: 'char-w', controlledBy: 'llm', status: 'active', displayOrder: 0 },
    { id: 'seat-k', type: 'CHARACTER', characterId: 'char-k', controlledBy: 'llm', status: 'active', displayOrder: 1 },
  ] as unknown as ChatParticipantBase[];
  const on = {
    id: 'row-0', chatId: 'chat-1', participantId: 'seat-w', characterId: 'char-w', entryIndex: 0,
    effectiveAt: '2026-12-02T10:00:00.000Z', kind: 'on', disguiseId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    disguiseName: 'Captain Ashby Vane',
    snapshot: {
      disguiseId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Captain Ashby Vane', aliases: [], pronouns: null, age: null,
      identity: 'A sea captain.', description: null, physicalDescription: null, physicalPrompts: {}, humanoid: true,
      wearerNotes: null, outfit: [], portraitImageId: null, source: null, takenAt: '2026-12-02T10:00:00.000Z',
    },
    announcement: 'swap', knownTo: ['seat-k'], outfitEntryBefore: null, sourceMountPointId: null, sourcePath: null,
    hostMessageId: null, source: 'operator', createdAt: '2026-12-02T10:00:00.000Z',
  } as unknown as ChatDisguiseTimelineRow;
  const cast = (viewer: Parameters<typeof buildOutwardCast>[1]) =>
    buildOutwardCast({ id: 'chat-1', participants }, viewer, new Map([[wearer.id, wearer]]), { ledger: buildDisguiseLedger([on]) });

  it('shows no title to a viewer who cannot place the disguise', () => {
    const card = buildOutwardIdentityCard(cast(ROOM_VIEWER).seat('seat-w')!.outward);
    expect(card).toContain('**Captain Ashby Vane**');
    expect(card).not.toContain('Title:');
  });

  it('shows the wearer\'s title to a seat in on it', () => {
    expect(buildOutwardIdentityCard(cast(seatViewer('seat-k')).seat('seat-w')!.outward)).toContain('Title: the harbourmaster');
  });
});
