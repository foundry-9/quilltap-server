/**
 * Prospero's context-window notices: a character's tools cut for room (#777)
 * and background tasks skipped for size (#772). Each is posted once when the
 * situation starts and again only when it changes.
 *
 * `jest.setup.ts` mocks `@/lib/repositories/factory`; the chat repository is
 * configured here.
 */

import {
  BACKGROUND_SKIP_KIND,
  TOOL_ROOM_KIND,
  buildBackgroundSkipContent,
  buildToolRoomContent,
  buildToolRoomOpaqueContent,
  postProsperoToolRoomNotice,
  postWindowSkipNotices,
} from '../writer';
import { drainWindowSkips, recordWindowSkip, MAX_PENDING_WINDOW_SKIPS } from '@/lib/llm/window-skips';
import { getRepositories } from '@/lib/repositories/factory';
import type { ChatEvent } from '@/lib/schemas/types';

const stored: Record<string, ChatEvent[]> = {};
const addMessage = jest.fn(async (chatId: string, message: ChatEvent) => {
  (stored[chatId] ??= []).push(message);
});

beforeEach(() => {
  for (const key of Object.keys(stored)) delete stored[key];
  addMessage.mockClear();
  drainWindowSkips();
  jest.mocked(getRepositories).mockReturnValue({
    chats: {
      findById: jest.fn(async (id: string) => ({ id })),
      addMessage,
      getMessages: jest.fn(async (id: string) => stored[id] ?? []),
    },
  } as never);
});

const cut = { characterName: 'Wren', modelName: 'qwen-mini', kept: ['search'], withheld: ['whisper', 'rng', 'state'] };

describe('tool-room notice (#777)', () => {
  it('names the tools in hand and the remedy, and gives the model the bare facts', () => {
    expect(buildToolRoomContent(cut)).toContain('carries only 1 of 4 tools while qwen-mini is at the helm');
    expect(buildToolRoomContent(cut)).toContain('`search`');
    expect(buildToolRoomContent(cut)).toContain('Tools dialog');
    expect(buildToolRoomOpaqueContent(cut)).toBe(
      "System: Wren's tools: 1 of 4 offered on qwen-mini; the rest do not fit the model's context window.",
    );
  });

  it('says so when no tool at all was sent', () => {
    const none = { ...cut, kept: [], withheld: ['search', 'whisper'] };
    expect(buildToolRoomContent(none)).toContain('must answer with no tools at all');
    expect(buildToolRoomOpaqueContent(none)).toContain('none of 2 offered on qwen-mini');
  });

  it('posts the first cut and pushes the row onto the turn\'s messages', async () => {
    const existing: ChatEvent[] = [];
    const posted = await postProsperoToolRoomNotice('chat-1', cut, existing);
    expect(posted).toMatchObject({ systemSender: 'prospero', systemKind: TOOL_ROOM_KIND });
    expect(existing).toEqual([posted]);
    expect(addMessage).toHaveBeenCalledTimes(1);
  });

  it('does not repeat an unchanged cut on later turns', async () => {
    const existing: ChatEvent[] = [];
    await postProsperoToolRoomNotice('chat-1', cut, existing);
    expect(await postProsperoToolRoomNotice('chat-1', cut, existing)).toBeNull();
    expect(addMessage).toHaveBeenCalledTimes(1);
  });

  it('posts again when the cut changes', async () => {
    const existing: ChatEvent[] = [];
    await postProsperoToolRoomNotice('chat-1', cut, existing);
    await postProsperoToolRoomNotice('chat-1', { ...cut, modelName: 'qwen-mid', kept: ['search', 'whisper'], withheld: ['rng', 'state'] }, existing);
    expect(addMessage).toHaveBeenCalledTimes(2);
  });

  it('keeps each character\'s notices apart', async () => {
    const existing: ChatEvent[] = [];
    await postProsperoToolRoomNotice('chat-1', cut, existing);
    await postProsperoToolRoomNotice('chat-1', { ...cut, characterName: 'Ansel' }, existing);
    expect(await postProsperoToolRoomNotice('chat-1', cut, existing)).toBeNull();
    expect(addMessage).toHaveBeenCalledTimes(2);
  });

  it('never mentions a character whose slate has always fit', async () => {
    const existing: ChatEvent[] = [];
    expect(await postProsperoToolRoomNotice('chat-1', { ...cut, kept: ['search', 'whisper'], withheld: [] }, existing)).toBeNull();
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('says once that the tools are back after a cut', async () => {
    const existing: ChatEvent[] = [];
    const whole = { ...cut, modelName: 'big-model', kept: ['search', 'whisper', 'rng', 'state'], withheld: [] };
    await postProsperoToolRoomNotice('chat-1', cut, existing);
    const back = await postProsperoToolRoomNotice('chat-1', whole, existing);
    expect(back?.content).toContain('full kit of tools in hand once more');
    expect(await postProsperoToolRoomNotice('chat-1', whole, existing)).toBeNull();
    expect(addMessage).toHaveBeenCalledTimes(2);
  });
});

const skip = {
  taskType: 'MEMORY_EXTRACTION',
  provider: 'OLLAMA',
  modelName: 'qwen-mini',
  connectionProfileId: 'profile-1',
  estimatedInputTokens: 9400,
  contextWindow: 8192,
};

describe('background-skip notice (#772)', () => {
  it('gives the sizes and the remedy', () => {
    const content = buildBackgroundSkipContent(skip);
    expect(content).toContain('9,400 tokens');
    expect(content).toContain('qwen-mini, which holds 8,192');
    expect(content).toContain('Max Context');
  });

  it('posts nothing when nothing was skipped', async () => {
    expect(await postWindowSkipNotices()).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('tells a chat once however many tasks were skipped, with the largest prompt', async () => {
    recordWindowSkip({ ...skip, chatId: 'chat-a' });
    recordWindowSkip({ ...skip, chatId: 'chat-a', estimatedInputTokens: 12000 });
    recordWindowSkip({ ...skip, chatId: 'chat-a', taskType: 'SUMMARIZATION' });
    expect(await postWindowSkipNotices()).toBe(1);
    expect(stored['chat-a']).toHaveLength(1);
    expect(stored['chat-a'][0]).toMatchObject({ systemSender: 'prospero', systemKind: BACKGROUND_SKIP_KIND });
    expect((stored['chat-a'][0] as { content: string }).content).toContain('12,000 tokens');
  });

  it('does not repeat itself on later skips, and speaks again when the window changes', async () => {
    recordWindowSkip({ ...skip, chatId: 'chat-b' });
    await postWindowSkipNotices();
    recordWindowSkip({ ...skip, chatId: 'chat-b' });
    expect(await postWindowSkipNotices()).toBe(0);
    recordWindowSkip({ ...skip, chatId: 'chat-b', contextWindow: 16384, estimatedInputTokens: 20000 });
    expect(await postWindowSkipNotices()).toBe(1);
    expect(stored['chat-b']).toHaveLength(2);
  });

  it('reads the chat, so a notice posted by another process is not repeated', async () => {
    recordWindowSkip({ ...skip, chatId: 'chat-c' });
    await postWindowSkipNotices();
    const standing = stored['chat-c'][0];
    // Another process (the job child after a restart) holds no memory of it.
    stored['chat-d'] = [standing];
    recordWindowSkip({ ...skip, chatId: 'chat-d' });
    expect(await postWindowSkipNotices()).toBe(0);
    expect(stored['chat-d']).toHaveLength(1);
  });

  it('tells each chat separately', async () => {
    recordWindowSkip({ ...skip, chatId: 'chat-e' });
    recordWindowSkip({ ...skip, chatId: 'chat-f' });
    expect(await postWindowSkipNotices()).toBe(2);
  });

  it('keeps nothing for a task tied to no chat, and bounds what it holds', () => {
    recordWindowSkip({ ...skip, chatId: null });
    expect(drainWindowSkips()).toEqual([]);
    for (let i = 0; i < MAX_PENDING_WINDOW_SKIPS + 50; i++) recordWindowSkip({ ...skip, chatId: `chat-${i}` });
    expect(drainWindowSkips()).toHaveLength(MAX_PENDING_WINDOW_SKIPS);
  });
});
