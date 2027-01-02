/**
 * A Salon turn whose own profile has no key to send (switched off, deleted, or
 * never named): nobody is called without one, a stand-in that has its key
 * answers, and where there is none the person is told which key it was. Real
 * turns and a real instance; the model is a script.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// ES modules the turn's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({ renderMarkdownHtml: async (text: string) => text, markdownFallbackHtml: (text: string) => text }));
/** Every call to a model, in order: the profile it ran on and the key it was sent. */
const mockCalls: Array<{ profile: string; apiKey: string }> = [];
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: async function* (call: { connectionProfile: { name: string }; apiKey: string }) {
    mockCalls.push({ profile: call.connectionProfile.name, apiKey: call.apiKey });
    yield { content: 'Quite so.' };
    yield { done: true, usage: { totalTokens: 1 }, rawResponse: {} };
  },
}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import type { MessageEvent } from '@/lib/schemas/types';
import { handleSendMessage, runStorytellerBid } from '@/lib/services/chat-message/orchestrator.service';

const OFF = 'The API key "Work account" is switched off.';
const repos = () => getRepositories();

let instance: RealInstance;
let ada: { id: string };
let names = 0;
const keys: Record<'good' | 'off' | 'oddly-named', string> = {} as never;

const profileOf = async (name: string, over: object = {}) => repos().connections.create({
  name: `${name} ${++names}`, provider: 'OPENAI', modelName: 'bench', isDefault: false, parameters: {}, tags: [],
  ...over,
} as never);
/** A chat whose one character answers on this profile. */
const chatOn = async (connectionProfileId: string, over: object = {}) => {
  const now = new Date().toISOString();
  const chat = await repos().chats.create({
    title: 'The Landing', tags: [], contextSummary: null, ...over,
    participants: [{
      id: crypto.randomUUID(), type: 'CHARACTER', characterId: ada.id, controlledBy: 'llm', displayOrder: 0, isActive: true,
      status: 'active', connectionProfileId, hasHistoryAccess: true, createdAt: now, updatedAt: now,
    }],
  } as never);
  await repos().chats.setOpeningState(chat.id, 'done');
  return chat;
};
const send = async (chatId: string, options: object = { content: 'Good morning.' }) => {
  const text = await new Response(await handleSendMessage(repos(), chatId, SINGLE_USER_ID, options as never)).text();
  const frames = text.split('\n\n').filter((part) => part.startsWith('data: ')).map((part) => JSON.parse(part.slice(6)));
  return { errors: frames.filter((frame) => frame.kind === 'error') };
};
const spoken = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((m): m is MessageEvent => m.type === 'message' && !m.systemSender);

beforeAll(async () => {
  instance = await startRealInstance('turn-with-unusable-key', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  const keyOf = async (label: string, isActive: boolean) => (await repos().connections.createApiKey({
    label, provider: 'OPENAI', key_value: `value of ${label}`, isActive, lastUsed: null,
  } as never)).id;
  keys.good = await keyOf('Spare account', true);
  keys.off = await keyOf('Work account', false);
  // Words that the patterns for a provider's own errors look for.
  keys['oddly-named'] = await keyOf('Account 404: token limit, does not support tools, malformed tool call', false);
  ada = await repos().characters.create({ name: 'Ada', firstMessage: 'The kettle is on.' } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => { mockCalls.length = 0; });

describe.each([
  ['is switched off', () => keys.off, 'OPENAI'],
  ['is switched off, and has a label that reads like a provider\'s error', () => keys['oddly-named'], 'OPENAI'],
  ['is gone', () => crypto.randomUUID(), 'OPENAI'],
  ['is gone, at a provider that can do without one', () => crypto.randomUUID(), 'OPENAI_COMPATIBLE'],
  ['was never named', () => null, 'OPENAI'],
])('a turn whose key %s', (_why, keyId, provider) => {
  it('is answered by the understudy, on the understudy\'s key, and the reply says who was asked', async () => {
    const spare = await profileOf('Spare', { apiKeyId: keys.good });
    const daily = await profileOf('Daily', { provider, apiKeyId: keyId(), fallbackProfileId: spare.id });
    const chat = await chatOn(daily.id);

    expect((await send(chat.id)).errors).toEqual([]);
    expect(mockCalls).toEqual([{ profile: spare.name, apiKey: 'value of Spare account' }]);
    const lines = await spoken(chat.id);
    expect(lines.map((line) => line.content)).toEqual(['Good morning.', 'Quite so.']);
    expect(lines[1]!.routeTrail).toEqual([
      expect.objectContaining({ profileName: daily.name, outcome: 'failed', trigger: 'auth' }),
      expect.objectContaining({ profileName: spare.name, outcome: 'answered' }),
    ]);
  });
});

it('a stand-in is drafted where the profile allows it', async () => {
  const spare = await profileOf('Spare', { apiKeyId: keys.good });
  const daily = await profileOf('Daily', { apiKeyId: keys.off, allowTierFallback: true });
  expect((await send((await chatOn(daily.id)).id)).errors).toEqual([]);
  expect(mockCalls).toEqual([{ profile: expect.stringMatching(/^Spare/), apiKey: 'value of Spare account' }]);
  await repos().connections.delete(spare.id);
});

it('where the understudy\'s key is off too, nobody is called and the person is told of both', async () => {
  const spare = await profileOf('Spare', { apiKeyId: keys.off });
  const daily = await profileOf('Daily', { apiKeyId: keys.off, fallbackProfileId: spare.id });
  const { errors } = await send((await chatOn(daily.id)).id);
  expect(errors).toEqual([expect.objectContaining({ details: expect.stringContaining(OFF) })]);
  expect(errors[0].details).toContain(`${spare.name} failed (auth)`);
  expect(mockCalls).toEqual([]);
});

it('with nobody to stand in, the turn is refused before anything is recorded or spent', async () => {
  const daily = await profileOf('Daily', { apiKeyId: keys.off });
  const chat = await chatOn(daily.id, { requestFullContextOnNextMessage: true });
  const { errors } = await send(chat.id);
  expect(errors).toEqual([expect.objectContaining({ details: expect.stringContaining(OFF), userMessagePersisted: false })]);
  expect(mockCalls).toEqual([]);
  expect(await spoken(chat.id)).toEqual([]);
  expect((await repos().chats.findById(chat.id))!.requestFullContextOnNextMessage).toBe(true);
});

it('a scripted first line is spoken, since it asks no model', async () => {
  const daily = await profileOf('Daily', { apiKeyId: keys.off });
  const chat = await chatOn(daily.id);
  expect((await send(chat.id, { continueMode: true, purpose: 'opening' })).errors).toEqual([]);
  expect((await spoken(chat.id)).map((line) => line.content)).toEqual(['The kettle is on.']);
  expect(mockCalls).toEqual([]);
});

it('an Unmoderated chat goes to the uncensored desk, on the desk\'s own key', async () => {
  const desk = await profileOf('Desk', { apiKeyId: keys.good, isDangerousCompatible: true });
  const daily = await profileOf('Daily', { apiKeyId: keys.off });
  const chat = await chatOn(daily.id, { conciergeMode: 'unmoderated' });
  expect((await send(chat.id)).errors).toEqual([]);
  expect(mockCalls).toEqual([{ profile: desk.name, apiKey: 'value of Spare account' }]);
  await repos().connections.delete(desk.id);
});

it('a post to a paused chat is recorded, since nobody is asked', async () => {
  const daily = await profileOf('Daily', { apiKeyId: keys.off });
  const chat = await chatOn(daily.id, { isPaused: true });
  expect((await send(chat.id)).errors).toEqual([]);
  expect((await spoken(chat.id)).map((line) => line.content)).toEqual(['Good morning.']);
  expect(mockCalls).toEqual([]);
});

it('a storyteller\'s bid is one call, so it is refused with the reason', async () => {
  const spare = await profileOf('Spare', { apiKeyId: keys.good });
  const daily = await profileOf('Daily', { apiKeyId: keys.off, fallbackProfileId: spare.id });
  const chat = await chatOn(daily.id);
  await expect(runStorytellerBid({
    chatId: chat.id, userId: SINGLE_USER_ID, participantId: chat.participants[0]!.id, roundId: crypto.randomUUID(),
  })).resolves.toEqual({ ok: false, reason: expect.stringContaining(OFF) });
  expect(mockCalls).toEqual([]);
});
