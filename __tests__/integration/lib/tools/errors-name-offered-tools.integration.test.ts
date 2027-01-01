/**
 * What a document or picture tool tells a model to do next names only tools the
 * model has this turn: offered, and within the turn's ceiling (S10.P9). The
 * offer keeps the name of a tool that the ceiling takes off the list, so a
 * turn without deletions must not be told to delete.
 */

jest.unmock('@/lib/auth/session');
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));

import '../../../helpers/real-instance-mocks';
import { executeToolCallWithContext, type ToolExecutionContext } from '@/lib/chat/tool-executor';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { BUILT_IN_TOOL_EFFECTS, offeredTools } from '@/lib/tools/effects';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';

let instance: RealInstance;
let shelf: string;
let character: { id: string };

const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i} of the harbor log.`).join('\n');
const NO_SUCH_PICTURE = '7c1f0e2a-5b7d-4f0e-9a51-0d3f5a6b7c8d';

async function makeStore(name: string): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

beforeAll(async () => {
  instance = await startRealInstance('errors-name-offered-tools');
  shelf = await makeStore('Shelf');
  await makeStore('Elsewhere');
  await writeDatabaseDocument(shelf, 'Notes/log.md', LONG);
  await writeDatabaseDocument(shelf, 'chart.mmd', 'graph TD; Quay --> Pier');
  character = await getRepositories().characters.create({ name: 'Odalys Quill', systemTransparency: true } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

/** Every built-in tool named in a text, the one that was called left out. */
function toolsNamed(text: string, called: string): string[] {
  const named = text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
  return [...new Set(named)].filter((name) => name !== called && name in BUILT_IN_TOOL_EFFECTS).sort();
}

async function refusal(tool: string, args: object, alsoOffered: string[], extra: Partial<ToolExecutionContext> = {}): Promise<string> {
  const answer = await executeToolCallWithContext({ name: tool, arguments: args as never }, {
    chatId: '',
    userId: 'user-1',
    toolOffer: offeredTools([tool, ...alsoOffered]),
    mountPool: {
      characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
      projectMountPointIds: [shelf], globalMountPointId: null, unread: [],
    },
    ...extra,
  });
  expect(answer).toMatchObject({ success: false, error: expect.any(String) });
  return answer.error!;
}

/** A call that fails, with the tools its message may point to. */
const CALLS: Array<[what: string, tool: string, args: object, pointsTo: string[], asCharacter?: boolean]> = [
  ['a store out of reach', 'doc_read_file', { mount_point: 'Elsewhere', path: 'a.md' }, ['doc_list_files']],
  ['a store out of reach', 'edit_custom_tool', { mount_point: 'Elsewhere', file: 'unlock' }, ['doc_list_files']],
  ['a missing document', 'doc_open_document', { mount_point: 'Shelf', path: 'a.md' }, ['doc_list_files']],
  ['a folder that holds something', 'doc_delete_folder', { mount_point: 'Shelf', path: 'Notes' }, ['doc_list_files']],
  ['a file, to a folder tool', 'doc_move_folder', { mount_point: 'Shelf', path: 'chart.mmd', new_path: 'Charts' }, ['doc_move_file']],
  ['a diagram', 'doc_read_heading', { mount_point: 'Shelf', path: 'chart.mmd', heading: 'Quay' }, ['doc_insert_text', 'doc_read_file', 'doc_str_replace']],
  ['a write that cuts a file short', 'doc_write_file', { mount_point: 'Shelf', path: 'Notes/log.md', content: 'Gone.' }, ['doc_insert_text', 'doc_str_replace']],
  ['a document, to a blob tool', 'doc_delete_blob', { mount_point: 'Shelf', path: 'chart.mmd' }, ['doc_delete_file']],
  ['an unknown picture', 'describe_image', { uuid: NO_SUCH_PICTURE }, ['generate_image', 'list_images']],
  ['a picture that was not kept', 'show_image', { uuid: NO_SUCH_PICTURE }, ['describe_image', 'keep_image'], true],
];

describe.each(CALLS)('%s (%s)', (_what, tool, args, pointsTo, asCharacter) => {
  const extra = () => (asCharacter ? { characterId: character.id } : {});

  it('names no tool that was not offered', async () => {
    expect(toolsNamed(await refusal(tool, args, [], extra()), tool)).toEqual([]);
  });

  it('names those that were', async () => {
    expect(toolsNamed(await refusal(tool, args, pointsTo, extra()), tool)).toEqual(pointsTo);
  });

  it('names one without the others', async () => {
    for (const only of pointsTo) {
      expect(toolsNamed(await refusal(tool, args, [only], extra()), tool)).toEqual([only]);
    }
  });
});

it('names list_documents where the research kit replaces doc_list_files', async () => {
  for (const [, tool, args] of CALLS.filter(([, , , pointsTo]) => pointsTo.includes('doc_list_files'))) {
    expect(toolsNamed(await refusal(tool, args, ['find_documents', 'list_documents']), tool)).toEqual(['list_documents']);
  }
});

it('names no tool above the ceiling of the turn, though it is on the offer', async () => {
  const shown = await refusal('doc_read_heading', { mount_point: 'Shelf', path: 'chart.mmd', heading: 'Quay' },
    ['doc_read_file', 'doc_str_replace', 'doc_insert_text'], { effectCeiling: 'read' });
  expect(toolsNamed(shown, 'doc_read_heading')).toEqual(['doc_read_file']);
  const write = await refusal('doc_write_file', { mount_point: 'Shelf', path: 'Notes/log.md', content: 'Gone.' }, ['doc_str_replace', 'doc_insert_text'], { effectCeiling: 'write' });
  expect(toolsNamed(write, 'doc_write_file')).toEqual(['doc_insert_text', 'doc_str_replace']);
});

it('says what it is about when it names no tool', async () => {
  expect(await refusal('doc_delete_folder', { mount_point: 'Shelf', path: 'Notes' }, []))
    .toBe('Folder is not empty: Notes. Only empty folders can be deleted.');
  expect(await refusal('doc_read_file', { mount_point: 'Elsewhere', path: 'a.md' }, []))
    .toMatch(/Retrying with a different spelling will not help\.$/);
});
