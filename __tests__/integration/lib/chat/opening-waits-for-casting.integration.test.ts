/**
 * A chat is not opened while it is still being cast (refactor 5.1, S7.P33,
 * L353). Continue Elsewhere copies the old conversation in with a turn of the
 * event loop between batches, and the new chat is in the list from its first
 * line on. Opened from another window then, it had Prospero's briefing, the
 * Host's scenario and the arrivals in the middle of the copied lines, and its
 * cast under their own names. A real instance, the real casting and opening.
 */

// An ad-hoc room queues its first turn: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// An ES module the autonomous room's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { castChat } from '@/lib/chat/opening/cast';
import { runOpening } from '@/lib/chat/opening/run';
import { createChatSchema } from '@/lib/chat/opening/schema';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { getRepositories } from '@/lib/repositories/factory';
import type { MessageEvent } from '@/lib/schemas/types';

/**
 * Olive and Hesper speak in turn, and a chat without Olive gets Hesper's half
 * alone. That half is more than two batches, so either copy gives the event
 * loop at least two turns with some of its lines in and some not.
 */
const LINES = 4 * ROWS_PER_TRANSCRIPT_BATCH + 100;

let instance: RealInstance | undefined;
let sourceId: string;
let profileId: string;
let hesper: string;
let tobiah: string;
let olive: string;
let disguise: { mountPointId: string; path: string };

const repos = () => getRepositories();
const seat = (characterId: string, controlledBy: 'llm' | 'user', displayOrder: number) => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, connectionProfileId: controlledBy === 'llm' ? profileId : null, status: 'active', isActive: true, displayOrder, hasHistoryAccess: true, createdAt: now, updatedAt: now };
};
const llm = (characterId: string) => ({ type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId });

/**
 * Continue the long chat with `request`, and call `open` for the new one on the
 * first turn of the event loop that finds some of its lines in and some not.
 * `states` is the run state seen on each such turn, and for a chat that gets
 * only part of the lines on every later one until it is cast.
 */
async function continueAndOpen(request: object) {
  const db = getRawDatabase()!;
  const filling = db.prepare(
    `SELECT m.chatId AS id, COUNT(*) AS n, c.runState AS runState FROM chat_messages m JOIN chats c ON c.id = m.chatId
      WHERE m.chatId NOT IN (SELECT value FROM json_each(?)) AND qt_text(m.content) LIKE 'Line %' GROUP BY m.chatId`,
  );
  const before = JSON.stringify((await repos().chats.findAll()).map((chat) => chat.id));
  const states: string[] = [];
  let opening: Promise<void> | undefined;
  let casting = true;
  const look = () => {
    if (!casting) return;
    const row = filling.get(before) as { id: string; n: number; runState: string } | undefined;
    if (row && row.n < LINES) {
      states.push(row.runState);
      opening ??= runOpening({ repos: repos(), chatId: row.id, userId: SINGLE_USER_ID, trigger: 'open' });
    }
    setImmediate(look);
  };
  setImmediate(look);
  const cast = await castChat(
    createChatSchema.parse({ continuationFromChatId: sourceId, ...request }),
    { userId: SINGLE_USER_ID, repos: repos() },
  );
  casting = false;
  if (!cast.ok) throw new Error(cast.refusal.message);
  expect(opening).toBeDefined();
  await opening;
  expect((await repos().chats.getOpeningState(cast.chat.id)).state).toBe('done');
  const rows = (await repos().chats.getMessages(cast.chat.id)).filter((row): row is MessageEvent => row.type === 'message');
  return { chatId: cast.chat.id, rows, states };
}

beforeAll(async () => {
  instance = await startRealInstance('opening-waits-for-casting', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  const make = async (name: string) => (await repos().characters.create({ name, description: 'Of the company.' } as never)).id;
  hesper = await make('Hesper');
  tobiah = await make('Tobiah');
  olive = await make('Olive');
  const shelf = (await resolveDisguiseLocation('character', hesper, repos(), { ensure: true }))!;
  await createDisguise(shelf, { name: 'Count Orlov' } as never);
  disguise = { mountPointId: shelf.mountPointId, path: 'Disguises/Count Orlov.md' };

  const cast = [seat(hesper, 'llm', 0), seat(tobiah, 'llm', 1), seat(olive, 'user', 2)];
  sourceId = (await repos().chats.create({ title: 'The Long Lamp', participants: cast } as never)).id;
  const start = Date.now() - 86_400_000;
  for (let n = 0; n < LINES; n++) {
    await repos().chats.addMessage(sourceId, {
      id: crypto.randomUUID(), type: 'message', role: n % 2 ? 'ASSISTANT' : 'USER', content: `Line ${n}`, attachments: [],
      participantId: cast[n % 2 ? 0 : 2].id, createdAt: new Date(start + n * 1000).toISOString(),
    } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('L353: a chat opened while its history is being copied in', () => {
  it('is opened after the last copied line, with its cast in the disguises chosen for them', async () => {
    const { rows } = await continueAndOpen({
      participants: [llm(hesper), llm(tobiah), { type: 'CHARACTER', characterId: olive, controlledBy: 'user' }],
      scenario: 'A lamp-lit cellar.',
      disguiseSelections: [{ characterId: hesper, mode: 'chosen', disguise }],
    });

    const isCopied = (row: MessageEvent) => /^Line \d+$/.test(row.content);
    expect(rows.filter(isCopied)).toHaveLength(LINES);
    const last = rows.findLastIndex(isCopied);
    const at = (kind: string) => rows.flatMap((row, index) => (row.systemKind === kind ? [index] : []));
    const briefings = rows.flatMap((row, index) => (row.systemSender === 'prospero' ? [index] : []));
    const welcomes = at('add');
    expect(briefings.length).toBeGreaterThan(0);
    expect(at('scenario')).toHaveLength(1);
    expect(welcomes).toHaveLength(2);
    expect([...briefings, ...at('scenario'), ...welcomes].filter((index) => index < last)).toEqual([]);

    const welcomed = welcomes.map((index) => rows[index].content).join('\n');
    expect(welcomed).toContain('Count Orlov');
    expect(welcomed).not.toContain('Hesper');
  }, 240_000);

  it('does not start an ad-hoc autonomous room before the copy is done', async () => {
    const { chatId, rows, states } = await continueAndOpen({ chatType: 'autonomous', participants: [llm(hesper), llm(tobiah)] });
    expect(rows.filter((row) => /^Line \d+$/.test(row.content))).toHaveLength(LINES / 2);
    // Opened on the first of these turns, and not started on any later one.
    expect(states.length).toBeGreaterThan(1);
    expect(new Set(states)).toEqual(new Set(['idle']));
    // The room is opened, and started, all the same.
    expect((await repos().chats.findById(chatId))!.runState).toBe('running');
  }, 240_000);
});
