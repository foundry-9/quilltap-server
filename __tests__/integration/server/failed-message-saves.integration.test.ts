/**
 * A message edit, move or delete that the database refused is an error, and a
 * 404 is said only of a line that is not there (refactor 5.1, S1.P12, L010).
 *
 * The routes, the middleware and the repositories are the real ones. The
 * database is locked by another connection, so every read before the save works.
 */

jest.unmock('@/lib/auth/session');
// ESM only, and no route here reads a font.
jest.mock('fontkit', () => ({}));
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { whileLocked } from '../../helpers/locked-database';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { DELETE, POST, PUT } from '@/server/routes/v1/messages/[id]/route';
import { handleBulkReattribute } from '@/server/routes/v1/chats/[id]/actions/bulk';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

let instance: RealInstance;
let chatId: string;
let line: string;
const seats = [randomUUID(), randomUUID()];

beforeAll(async () => {
  instance = await startRealInstance('failed-message-saves', { template: true });
  // The first request of an instance writes the user's own row; the ones here come later.
  await getServerSession();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  const repos = getRepositories();
  const now = new Date().toISOString();
  const characters = await Promise.all(['Orla', 'Tobias'].map((name) => repos.characters.create({ name } as never)));
  const chat = await repos.chats.create({
    title: 'The Orangery', contextSummary: null, tags: [],
    participants: characters.map(({ id }, displayOrder) => ({
      id: seats[displayOrder], type: 'CHARACTER', characterId: id, controlledBy: 'llm', displayOrder,
      isActive: true, createdAt: now, updatedAt: now,
    })),
  } as never);
  chatId = chat.id;
  line = randomUUID();
  await repos.chats.addMessage(chatId, {
    type: 'message', id: line, role: 'ASSISTANT', content: 'The figs are in.', participantId: seats[0],
    attachments: [], createdAt: now,
  } as never);
});

const stored = () => getRepositories().chats.findMessage(chatId, line);
const at = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const send = (path: string, method: string, body?: unknown) => new Request(`http://localhost/api/v1/${path}`, {
  method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
});

const edit = (id = line) => PUT(send(`messages/${id}`, 'PUT', { content: 'The figs are out.' }), at(id));
const reattribute = (id = line) =>
  POST(send(`messages/${id}?action=reattribute`, 'POST', { newParticipantId: seats[1] }), at(id));
const remove = (id = line) => DELETE(send(`messages/${id}`, 'DELETE'), at(id));
/** The action itself: the chat's whole route loads modules that Jest cannot. */
const moveAll = async () => handleBulkReattribute(
  send(`chats/${chatId}?action=bulk-reattribute`, 'POST', {
    sourceParticipantId: seats[0], targetParticipantId: seats[1], roleFilter: 'both',
  }),
  chatId,
  (await getRepositories().chats.findById(chatId))!,
  { user: { id: SINGLE_USER_ID }, repos: getRepositories() } as never,
);

it.each([
  ['an edit', edit],
  ['a move to another speaker', reattribute],
  ['a delete', remove],
])('%s that could not be saved is a server error, and the line is as it was', async (_what, act) => {
  const response = await whileLocked('main', () => act());

  expect(response.status).toBe(500);
  expect(await stored()).toMatchObject({ content: 'The figs are in.', participantId: seats[0] });
});

it('a move of every line of a speaker, none of which could be saved, is an error', async () => {
  await expect(whileLocked('main', moveAll)).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
  expect(await stored()).toMatchObject({ participantId: seats[0] });

  expect(await (await moveAll()).json()).toMatchObject({ messagesUpdated: 1 });
});

it.each([['an edit', edit], ['a move to another speaker', reattribute], ['a delete', remove]])(
  '%s of a line that is not there is a 404', async (_what, act) => {
    expect((await act(randomUUID())).status).toBe(404);
  });

it('an edit, a move and a delete still work', async () => {
  expect((await edit()).status).toBe(200);
  expect((await reattribute()).status).toBe(200);
  expect(await stored()).toMatchObject({ content: 'The figs are out.', participantId: seats[1] });
  expect((await remove()).status).toBe(200);
  expect(await stored()).toBeNull();
});
