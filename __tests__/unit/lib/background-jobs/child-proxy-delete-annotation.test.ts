/**
 * @jest-environment node
 *
 * `delete_annotation` in the job child (#416).
 *
 * An autonomous room runs its tools in the forked job child, where a
 * repository write is buffered for the parent and hands back the synthetic
 * `undefined`. The handler used to branch on `deleteAnnotation`'s return, so a
 * delete that the batch then applied was reported as "No annotation found".
 * It now asks `findByMessageIndex` first and reports from that read.
 */

import { executeDeleteAnnotationTool } from '@/lib/tools/handlers/delete-annotation-handler';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as realRepositorySource } from '@/lib/database/repositories';
import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}));

const context = { userId: 'user-1', chatId: 'chat-1', characterName: 'Ada' };

let annotations: { findByMessageIndex: jest.Mock; deleteAnnotation: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  annotations = {
    findByMessageIndex: jest.fn(),
    // Never reached in the child: the proxy buffers the call.
    deleteAnnotation: jest.fn(async () => true),
  };
  jest.mocked(realRepositorySource).mockReturnValue({ conversationAnnotations: annotations } as never);
  // The handler's repositories are the child's buffering proxy.
  jest.mocked(getRepositories).mockImplementation(() => getChildRepositoriesProxy());
});

afterEach(() => {
  __resetProxyCacheForTesting();
});

it('reports success for an annotation it finds, and buffers the delete for the parent', async () => {
  annotations.findByMessageIndex.mockResolvedValue({
    id: 'ann-1', chatId: 'chat-1', messageIndex: 4, characterName: 'Ada', content: 'A note',
  });

  const { result, writes } = await runWithJobScope('job-annotation', async () => {
    const result = await executeDeleteAnnotationTool({ message_index: 4 }, context);
    return { result, writes: flushPendingWrites() };
  });

  expect(result).toEqual({ success: true, message_index: 4, character_name: 'Ada' });
  expect(annotations.findByMessageIndex).toHaveBeenCalledWith('chat-1', 4, 'Ada');
  expect(writes).toEqual([
    { method: 'conversationAnnotations.deleteAnnotation', args: ['chat-1', 4, 'Ada'] },
  ]);
  expect(annotations.deleteAnnotation).not.toHaveBeenCalled();
});

it('reports "No annotation found" only when the read finds none, and buffers nothing', async () => {
  annotations.findByMessageIndex.mockResolvedValue(null);

  const { result, writes } = await runWithJobScope('job-annotation-missing', async () => {
    const result = await executeDeleteAnnotationTool({ message_index: 7 }, context);
    return { result, writes: flushPendingWrites() };
  });

  expect(result.success).toBe(false);
  expect(result.error).toBe('No annotation found for this message.');
  expect(writes).toEqual([]);
});
