/**
 * Whoever sits in an imported SillyTavern chat was there from its first line
 * (refactor 5.1, S14.P2). A seat without history access reads nothing older
 * than its own date, so a seat dated at the import could read none of the
 * conversation that was imported. A real instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { filterMessagesByHistoryAccess, historyCutFor, lateJoinCutFor } from '@/lib/chat/context/message-attribution';
import { buildContext } from '@/lib/chat/context-manager';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import type { STChat, STMessage } from '@/lib/sillytavern/chat';
import type { MessageEvent } from '@/lib/schemas/types';

const FIRST = Date.parse('2024-02-03T10:00:00.000Z');
const minute = (n: number) => FIRST + n * 60_000;

let instance: RealInstance | undefined;
let profileId: string;
const repos = () => getRepositories();
const makeCharacter = async (name: string) =>
  (await repos().characters.create({ name, description: 'Keeps the lamps.' } as never)).id;

const said = (name: string, mes: string, send_date: unknown, more: Partial<STMessage> = {}): STMessage =>
  ({ name, is_user: name === 'Tobiah', is_name: true, send_date, mes, ...more }) as STMessage;

const conversation = (): STMessage[] => [
  said('Tobiah', 'Is the lamp lit?', minute(0)),
  said('Hesper', 'It has been lit since four.', minute(1)),
  said('Tobiah', 'And the fog?', minute(2)),
  said('Hesper', 'Thick as porridge.', minute(3)),
];
const WORDS = conversation().map((line) => line.mes);

/** Import through the wizard: Tobiah is played by the person, Hesper by the AI. */
async function importWithPersona(chatData: STChat) {
  const [tobiah, hesper] = [await makeCharacter('Tobiah'), await makeCharacter('Hesper')];
  const { chat } = await importMultiCharacterChat(SINGLE_USER_ID, {
    chatData,
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: tobiah, controlledBy: 'user' },
      { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: hesper, controlledBy: 'llm' },
    ],
    defaultConnectionProfileId: profileId,
  }, repos());
  return { chatId: chat.id, tobiah, hesper };
}

async function stored(chatId: string) {
  const chat = (await repos().chats.findById(chatId))!;
  const lines = (await repos().chats.getMessages(chatId)).filter((event): event is MessageEvent => event.type === 'message');
  const seatOf = (characterId: string) => chat.participants.find((seat) => seat.characterId === characterId)!;
  const readBy = (characterId: string) =>
    filterMessagesByHistoryAccess(
      lines.map(({ content, createdAt }) => ({ content, createdAt })),
      historyCutFor(seatOf(characterId), lines),
    ).map((line) => line.content);
  return { chat, lines, seatOf, readBy };
}

/** The history the model is sent for this character's next reply. */
async function historySentFor(chatId: string, characterId: string) {
  const { chat, lines, seatOf } = await stored(chatId);
  const cast = new Map<string, any>();
  for (const seat of chat.participants) cast.set(seat.characterId!, await repos().characters.findById(seat.characterId!));
  const built = await buildContext({
    provider: 'OPENAI',
    modelName: 'gpt-4o',
    userId: SINGLE_USER_ID,
    character: cast.get(characterId),
    chat,
    existingMessages: lines,
    newUserMessage: 'Shall I bring a lantern?',
    skipMemories: true,
    respondingParticipant: seatOf(characterId),
    allParticipants: chat.participants,
    participantCharacters: cast,
    messagesWithParticipants: lines,
  } as never);
  return built.messages.map((message) => message.content).join('\n');
}

const join = async (chatId: string, characterId: string) => {
  await repos().chats.addParticipant(chatId, {
    type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId,
    displayOrder: 2, isActive: true, status: 'active',
  } as never);
};

beforeAll(async () => {
  instance = await startRealInstance('sillytavern-history');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('L267: the wizard import', () => {
  it('hides no line from any seat, and the character is sent the whole conversation', async () => {
    const { chatId, tobiah, hesper } = await importWithPersona({ messages: conversation() });
    const { readBy } = await stored(chatId);

    expect(readBy(tobiah)).toEqual(WORDS);
    expect(readBy(hesper)).toEqual(WORDS);
    const sent = await historySentFor(chatId, hesper);
    for (const words of WORDS) expect(sent).toContain(words);
  });

  it('begins a character added later at its joining', async () => {
    const { chatId, hesper } = await importWithPersona({ messages: conversation() });
    const late = await makeCharacter('Quillon');
    await join(chatId, late);

    const { chat, lines, seatOf, readBy } = await stored(chatId);
    expect(readBy(late)).toEqual([]);
    expect(lateJoinCutFor(chat, seatOf(late), lines)).toBe(seatOf(late).createdAt);
    expect(readBy(hesper)).toEqual(WORDS);
    const sent = await historySentFor(chatId, late);
    for (const words of WORDS) expect(sent).not.toContain(words);
  });

  it('dates the chat and its seats by the file, and never after a line of it', async () => {
    const startOf = async (chatData: STChat) => {
      const { chatId } = await importWithPersona(chatData);
      const { chat, lines, readBy, seatOf } = await stored(chatId);
      for (const seat of chat.participants) {
        expect(readBy(seat.characterId!)).toHaveLength(lines.length);
        expect(seatOf(seat.characterId!).createdAt).toBe(chat.createdAt);
      }
      return Date.parse(chat.createdAt);
    };
    const messages = conversation();

    expect(await startOf({ messages, create_date: minute(-5) })).toBe(minute(-5));
    // A date after the first line, one that cannot be read, and none.
    expect(await startOf({ messages, create_date: minute(2) })).toBe(minute(0));
    expect(await startOf({ messages, create_date: 'some time ago' as never })).toBe(minute(0));
    expect(await startOf({ messages })).toBe(minute(0));
    // A line, or a swipe, that is older than the first line.
    expect(await startOf({ messages: [...messages, said('Hesper', 'Earlier.', minute(-9))] })).toBe(minute(-9));
    expect(await startOf({
      messages: [said('Hesper', 'Two.', minute(0), {
        swipes: ['One.', 'Two.'], swipe_id: 1,
        swipe_info: [
          { send_date: minute(-3), gen_started: 0, gen_finished: 0 },
          { send_date: minute(0), gen_started: 0, gen_finished: 0 },
        ],
      })],
    })).toBe(minute(-3));
  });

  it('takes a file with no line, and one with no date that can be read, in the order of the file', async () => {
    const before = Date.now();
    const empty = await stored((await importWithPersona({ messages: [] })).chatId);
    expect(Date.parse(empty.chat.createdAt)).toBeGreaterThanOrEqual(before);

    const undated = conversation().map((line, at) => ({ ...line, send_date: [undefined, '', null, 'long ago'][at] as never }));
    const { chatId, hesper } = await importWithPersona({ messages: undated });
    const { lines, readBy } = await stored(chatId);
    expect(lines.map((line) => line.content)).toEqual(WORDS);
    expect(readBy(hesper)).toEqual(WORDS);
  });
});

describe('L267: the one-character import', () => {
  it('keeps its history after a second character joins', async () => {
    const hesper = await makeCharacter('Hesper');
    const { chat: { id: chatId } } = await importLegacyChat(
      { chatData: { messages: conversation(), create_date: minute(-1) }, characterId: hesper, connectionProfileId: profileId },
      repos(),
    );
    await join(chatId, await makeCharacter('Quillon'));

    const { chat, readBy } = await stored(chatId);
    expect(Date.parse(chat.createdAt)).toBe(minute(-1));
    expect(readBy(hesper)).toEqual(WORDS);
    const sent = await historySentFor(chatId, hesper);
    for (const words of WORDS) expect(sent).toContain(words);
  });
});
