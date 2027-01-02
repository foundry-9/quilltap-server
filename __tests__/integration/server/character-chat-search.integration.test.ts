/**
 * The search box of a character's Conversations list, through its route on a
 * real instance: messages are found by whole words, the last by its beginning,
 * in what was said, as the search bar finds them. A title is found by any part,
 * and so is text in a script written without spaces.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { handleGet } from '@/server/routes/v1/characters/[id]/handlers/get';

let instance: RealInstance | undefined;
let characterId: string;
let day = 0;

/** One chat of the character's, with one line in it. */
async function chatWith(title: string, content: string, line: Record<string, unknown> = {}): Promise<void> {
  const now = new Date(Date.UTC(2026, 0, ++day)).toISOString();
  const chat = await getRepositories().chats.create({
    title, contextSummary: null, tags: [],
    participants: [{
      id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0,
      isActive: true, createdAt: now, updatedAt: now,
    }],
  } as never);
  await getRepositories().chats.addMessage(chat.id, {
    id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content, attachments: [], createdAt: now, ...line,
  } as never);
}

async function found(search: string): Promise<string[]> {
  const url = `http://localhost/api/v1/characters/${characterId}?action=chats&limit=200&search=${encodeURIComponent(search)}`;
  const ctx = { user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: getRepositories() };
  const response = await handleGet(new Request(url), ctx as never, characterId);
  expect(response.status).toBe(200);
  const { chats, total } = (await response.json()) as { chats: Array<{ title: string }>; total: number };
  expect(total).toBe(chats.length);
  return chats.map((chat) => chat.title).sort();
}

beforeAll(async () => {
  instance = await startRealInstance('character-chat-search', { template: true });
  characterId = (await getRepositories().characters.create({ name: 'Ottoline Fenwick' } as never)).id;
  await chatWith('Garden', 'They met under the arbour.');
  await chatWith('Quay', 'The harbour was empty.');
  await chatWith('Notice', 'The arbour is closed.', { systemSender: 'host' });
  await chatWith('Bubble', 'The arbour is open.', { customAnnouncer: { kind: 'custom', displayName: 'Town Crier' } });
  await chatWith('Seaboard', 'Nothing of note.');
  await chatWith('Lunch', 'We ate at the café.');
  await chatWith('Trade', 'I write C++ for a living.');
  await chatWith('Engawa', '昨日Ottolineと庭園で会った。');
  await chatWith('Khlong', 'เราเดินในสวนหลังบ้าน');
  await chatWith('Kokuban', '本日の庭園は休みです。', { systemSender: 'host' });
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('searching a character\'s conversations', () => {
  it('finds a word by its beginning, and not the inside of one', async () => {
    expect(await found('arb')).toEqual(['Garden']);
  });

  it('finds only what was said, not what the staff or an announcer posted', async () => {
    expect(await found('arbour is')).toEqual([]);
  });

  it('ignores accents and capitals', async () => {
    expect(await found('CAFE')).toEqual(['Lunch']);
  });

  it('still finds a title by any part of it', async () => {
    expect(await found('aboa')).toEqual(['Seaboard']);
  });

  it('still finds punctuation and a single letter', async () => {
    expect(await found('C++')).toEqual(['Trade']);
    expect(await found('v')).toEqual(['Trade']);
  });

  it('still finds any part of a text in a script without spaces', async () => {
    expect(await found('庭園で')).toEqual(['Engawa']);
    expect(await found('สวน')).toEqual(['Khlong']);
    expect(await found('Ottolineと庭園')).toEqual(['Engawa']);
  });

  it('leaves out a staff post in a script without spaces too', async () => {
    expect(await found('庭園')).toEqual(['Engawa']);
  });
});
