/**
 * Reads made only for the answer, once the change is saved, and names beside a
 * row: a failed one costs that detail and never the answer (refactor 5.1,
 * S1.P18). The strict scope stands for repositories whose reads throw.
 */

jest.mock('@/lib/chat/apply-chat-merge', () => ({ applyChatMerge: jest.fn() }));

import { enrichWithApiKey, enrichWithDefaultImage } from '@/lib/api/middleware/enrichment';
import { applyChatMerge } from '@/lib/chat/apply-chat-merge';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { handleMergeConversation } from '@/server/routes/v1/chats/[id]/actions/merge';
import { fakeRepositories } from '../../../../../../../helpers/fake-repositories';

const TARGET = '11111111-1111-4111-8111-111111111111';
const SOURCE = '22222222-2222-4222-8222-222222222222';

it('a merge that is made is not reported as failed', async () => {
  jest.mocked(applyChatMerge).mockResolvedValue({
    mergedCharacterIds: ['char-1'], skippedAlreadyPresentCharacterIds: [], skippedArchivedCharacterIds: [], notSeated: [],
  } as never);
  const repos = fakeRepositories();
  repos.failReads('chats', 'findById');
  repos.mocks.chats.findById.mockResolvedValueOnce({ id: SOURCE } as never);
  const res = await withStrictRepositoryFailures(() => handleMergeConversation(
    { json: async () => ({ sourceChatId: SOURCE }) } as never, TARGET, { id: TARGET, title: 'Target' } as never,
    { user: { id: 'user-1' }, repos: repos.container } as never,
  ));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ success: true, chat: { title: 'Target' } });
});

it('a source chat that cannot be read is an error, and nothing is merged', async () => {
  jest.mocked(applyChatMerge).mockClear();
  const repos = fakeRepositories();
  repos.failReads('chats', 'findById');
  await expect(withStrictRepositoryFailures(() => handleMergeConversation(
    { json: async () => ({ sourceChatId: SOURCE }) } as never, TARGET, { id: TARGET } as never,
    { user: { id: 'user-1' }, repos: repos.container } as never,
  ))).rejects.toMatchObject({ code: 'READ_FAILED' });
  expect(applyChatMerge).not.toHaveBeenCalled();
});

it('an entry is shown without a picture or a key that cannot be read', async () => {
  const repos = fakeRepositories();
  repos.failReads('docMountFileLinks');
  repos.failReads('connections', 'findApiKeyById');
  await withStrictRepositoryFailures(async () => {
    expect(await enrichWithDefaultImage(SOURCE, repos.container)).toBeNull();
    expect(await enrichWithApiKey(SOURCE, repos.container)).toBeNull();
  });
});
