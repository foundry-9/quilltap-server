/**
 * Replacing text in a chat's messages leaves the conversation archive
 * describing the old wording until the chat is rendered again, so the shared
 * door queues that render for every chat it changes: in the backfill lane,
 * and without forcing every chunk to re-embed.
 */

import { replaceInChatMessages } from '@/lib/search-replace/replace-chat-messages';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import { getRepositories } from '@/lib/repositories/factory';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueConversationRender: jest.fn() }));

const matcher = createTextMatcher('Old Town', 'New Town', { caseSensitive: false, wholeWord: true });
const replaceInMessages = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getRepositories).mockReturnValue({ chats: { replaceInMessages } } as never);
  jest.mocked(enqueueConversationRender).mockResolvedValue({ jobId: 'job-1', isNew: true });
});

const counts = (spoken: number, staff = 0) => ({
  spoken: { messages: spoken, occurrences: spoken * 2 },
  staff: { messages: staff, occurrences: staff },
});

it('passes the matcher\'s own rules to the repository and queues a render when rows changed', async () => {
  replaceInMessages.mockResolvedValue(counts(2, 1));

  const outcome = await replaceInChatMessages('chat-1', matcher, 'user-1', ['spoken']);

  expect(replaceInMessages).toHaveBeenCalledWith('chat-1', 'Old Town', 'New Town', {
    match: { caseSensitive: false, wholeWord: true },
    classes: ['spoken'],
  });
  expect(enqueueConversationRender).toHaveBeenCalledWith('user-1', { chatId: 'chat-1' }, { lane: 'backfill' });
  expect(outcome).toEqual({ counts: counts(2, 1), messagesUpdated: 3, renderQueued: true });
});

it('queues nothing when no row changed', async () => {
  replaceInMessages.mockResolvedValue(counts(0));

  const outcome = await replaceInChatMessages('chat-1', matcher, 'user-1');

  expect(enqueueConversationRender).not.toHaveBeenCalled();
  expect(outcome.renderQueued).toBe(false);
});

it('still reports the rewrite when the render cannot be queued', async () => {
  replaceInMessages.mockResolvedValue(counts(1));
  jest.mocked(enqueueConversationRender).mockRejectedValue(new Error('queue closed'));

  const outcome = await replaceInChatMessages('chat-1', matcher, 'user-1');

  expect(outcome.messagesUpdated).toBe(1);
  expect(outcome.renderQueued).toBe(false);
});
