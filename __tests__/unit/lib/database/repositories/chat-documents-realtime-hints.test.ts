/**
 * #1153: a window that shows a chat follows every change to the chat's open
 * documents, whoever made it and whether or not the Librarian posted a note.
 *
 * Every writer of a `chat_documents` row (an open, a close, a move's sweep, the
 * close after a delete, a job's replayed write, an import, a restore) ends in
 * the repository's `_create`, `_update` or `_delete`, so that is where the
 * `chatDocuments` hint is published, scoped by the chat.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository';
import { ChatDocumentsRepository } from '@/lib/database/repositories/chat-documents.repository';
import { queryKeys } from '@/lib/query/keys';
import { queryKeysForTopic } from '@/lib/realtime/topic-map';

const CHAT = '11111111-1111-4111-8111-111111111111';
const ROW = { id: 'doc-1', chatId: CHAT, filePath: 'Scenarios/The quay.md', scope: 'document_store', mountPoint: 'store-1', isActive: true };

const base = AbstractBaseRepository.prototype as any;

describe('ChatDocumentsRepository realtime hints', () => {
  let repo: ChatDocumentsRepository;
  beforeEach(() => {
    mockPublishRealtime.mockReset();
    repo = new ChatDocumentsRepository();
  });
  afterEach(() => jest.restoreAllMocks());

  it('tells the chat when a document is closed, with no note needed', async () => {
    jest.spyOn(base, '_update').mockResolvedValue({ ...ROW, isActive: false });

    await repo.update(ROW.id, { isActive: false });

    expect(mockPublishRealtime).toHaveBeenCalledTimes(1);
    expect(mockPublishRealtime).toHaveBeenCalledWith('chatDocuments', CHAT);
  });

  it('tells the chat when a row is made, and when one is removed', async () => {
    jest.spyOn(base, '_create').mockResolvedValue(ROW);
    jest.spyOn(base, '_delete').mockResolvedValue(true);
    jest.spyOn(repo, 'findById').mockResolvedValue(ROW as never);

    await repo.create(ROW as never);
    await repo.delete(ROW.id);

    expect(mockPublishRealtime.mock.calls).toEqual([['chatDocuments', CHAT], ['chatDocuments', CHAT]]);
  });

  it('says nothing when no row was changed or removed', async () => {
    jest.spyOn(base, '_update').mockResolvedValue(null);
    jest.spyOn(base, '_delete').mockResolvedValue(false);
    jest.spyOn(repo, 'findById').mockResolvedValue(null);

    await repo.update('gone', { isActive: false });
    await repo.delete('gone');

    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });

  it('still deletes when the row cannot be read first', async () => {
    const remove = jest.spyOn(base, '_delete').mockResolvedValue(true);
    jest.spyOn(repo, 'findById').mockRejectedValue(new Error('disk I/O error'));

    await expect(repo.delete(ROW.id)).resolves.toBe(true);

    expect(remove).toHaveBeenCalledWith(ROW.id);
    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });

  it('reaches the lists of documents lately open, and no other chat', () => {
    expect(queryKeysForTopic('chatDocuments', CHAT)).toEqual([
      queryKeys.chats.recentDocuments(CHAT),
      queryKeys.documents.recentDocuments(),
    ]);
    expect(queryKeysForTopic('chatDocuments')).toEqual([queryKeys.documents.recentDocuments()]);
  });
});
