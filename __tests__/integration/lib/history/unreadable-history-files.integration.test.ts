/**
 * A history whose rubric or standing facts are there and cannot be read
 * (refactor 5.1, S1.P6, L027). A sweep took them for missing: it drafted with
 * no rubric, filed the entry and moved its cursor past what it had read, so the
 * lines were never judged by the rubric. A real instance, both kinds of store.
 * No model is asked anything.
 */

jest.unmock('@/lib/file-storage/manager');
// An ES module Jest cannot load; the chat's code reaches it through the theme tools.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({
  ...jest.requireActual('@/lib/background-jobs/processor'),
  ensureProcessorRunning: jest.fn(),
}));
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}));
jest.mock('@/lib/history/route', () => ({
  ...jest.requireActual('@/lib/history/route'),
  resolveHistoryRoute: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { resolveStandingFacts } from '@/lib/chat/context/standing-facts';
import { HISTORY_RUBRIC_PATH, HISTORY_STANDING_PATH } from '@/lib/history/entry';
import { readHistoryView, startHistory, updateHistorySweep } from '@/lib/history/manage';
import { resolveHistoryRoute } from '@/lib/history/route';
import { planStandingProposal } from '@/lib/history/standing';
import { readHistoryDocument, replaceHistoryDocument, resolveHistoryOwnerStore } from '@/lib/history/store';
import { runHistorySweep } from '@/lib/history/sweep';
import { handleSceneCloseStanding } from '@/lib/scene-close/routes/scene-close-actions';
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(60_000);

const RUBRIC = 'Only what changes the ferry timetable matters.';
const SEAT = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001', type: 'CHARACTER', characterId: 'aaaaaaaa-0000-4000-8000-000000000002', controlledBy: 'user',
  displayOrder: 0, isActive: true, status: 'active', createdAt: '2026-11-19T08:00:00.000Z', updatedAt: '2026-11-19T08:00:00.000Z',
};
const FACTS = 'The ferry runs at noon.';

const model = jest.mocked(executeCheapLLMTask);
/** What the drafting model finds, whoever asks. */
const answersOne = () => {
  jest.mocked(resolveHistoryRoute).mockResolvedValue({ selection: { provider: 'OPENAI', modelName: 'none' }, uncensoredFallback: null, maxTokens: 1000 } as never);
  model.mockResolvedValue({ success: true, result: [{ lead: 'The ferry was late', text: 'It came at one.', timePhrase: null, worldChange: null }] } as never);
};

let instance: RealInstance;
let root: string;
let mend: (() => void) | undefined;
const repos = () => getRepositories();

beforeAll(async () => {
  instance = await startRealInstance('unreadable-history', { template: true });
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'unreadable-history-'));
}, 240_000);
afterEach(() => {
  mend?.();
  mend = undefined;
  jest.restoreAllMocks();
});
afterAll(async () => {
  await instance?.stop();
  if (root) await fsp.rm(root, { recursive: true, force: true });
});

describe.each(['database', 'filesystem'] as const)('in a %s store', (mountType) => {
  let project: { id: string };
  let history: { id: string };
  let store: string;
  let chat: { id: string };
  let folder: string;

  const write = async (file: string, text: string) =>
    replaceHistoryDocument(store, file, text, (await readHistoryDocument(store, file))?.mtime ?? null);
  /** The file is there and its text does not come: a table that is damaged, or a disk that fails. */
  const failReadsOf = (file: string, code = 'EIO') => {
    if (mountType === 'database') {
      mend = instance.breakTable('doc_mount_documents');
      return;
    }
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    jest.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (!String(args[0]).endsWith(file)) return real(...args);
      throw Object.assign(new Error(`${code}: i/o error, read`), { code, syscall: 'read' });
    }) as never);
  };
  const cursors = () => repos().historySweepCursors.findByHistoryId(history.id);
  const entries = async () => (await repos().historyFilings.findByHistoryId(history.id)).filter((f) => f.kind === 'entry');

  beforeEach(async () => {
    model.mockReset();
    answersOne();
    project = await repos().projects.create({ name: `Ferry ${crypto.randomUUID()}` } as never);
    history = await startHistory('project', project.id, { sweepEnabled: true });
    await updateHistorySweep('project', project.id, { sweepFrom: '2026-11-01T00:00:00.000Z' });
    store = (await resolveHistoryOwnerStore('project', project.id))!.mountPointId;
    if (mountType === 'filesystem') {
      folder = await fsp.mkdtemp(path.join(root, 'store-'));
      await fsp.mkdir(path.join(folder, 'Knowledge/History'), { recursive: true });
      await repos().docMountPoints.update(store, { mountType: 'filesystem', basePath: folder });
      await fsp.writeFile(path.join(folder, HISTORY_RUBRIC_PATH), RUBRIC);
      await fsp.writeFile(path.join(folder, HISTORY_STANDING_PATH), FACTS);
    } else {
      await write(HISTORY_RUBRIC_PATH, RUBRIC);
      await write(HISTORY_STANDING_PATH, FACTS);
    }
    chat = await repos().chats.create({
      title: 'The quay', contextSummary: null, tags: [], participants: [SEAT], projectId: project.id, lastMessageAt: '2026-11-19T09:05:00.000Z',
    } as never);
    await repos().chats.addMessage(chat.id, {
      id: crypto.randomUUID(), type: 'message', role: 'USER', participantId: SEAT.id, content: 'The ferry is late.', attachments: [], createdAt: '2026-11-19T09:00:00.000Z',
    } as never);
  });

  it.each([['rubric', HISTORY_RUBRIC_PATH], ['standing facts', HISTORY_STANDING_PATH]])(
    'a sweep that cannot read its %s fails before it drafts, and reads the same lines when asked again', async (_what, file) => {
      failReadsOf(file);
      await expect(runHistorySweep({ historyId: history.id, ignoreWait: true })).rejects.toMatchObject({ code: 'READ_FAILED' });
      expect(model).not.toHaveBeenCalled();
      expect(await entries()).toEqual([]);
      expect((await cursors()).size).toBe(0);
      expect((await repos().histories.findById(history.id))!.lastSweptAt).toBeFalsy();

      mend?.();
      mend = undefined;
      jest.restoreAllMocks();
      answersOne();
      expect(await runHistorySweep({ historyId: history.id, ignoreWait: true })).toMatchObject({ itemCount: 1 });
      expect(JSON.stringify(model.mock.calls[0][1])).toContain(RUBRIC);
      expect(await entries()).toHaveLength(1);
      expect((await cursors()).size).toBe(1);
    });

  it('a history without the two files is swept as before', async () => {
    if (mountType === 'filesystem') await fsp.rm(path.join(folder, 'Knowledge'), { recursive: true });
    else for (const file of [HISTORY_RUBRIC_PATH, HISTORY_STANDING_PATH]) {
      const link = await repos().docMountFileLinks.findByMountPointAndPath(store, file);
      await repos().docMountFileLinks.deleteWithGC(link!.id);
    }
    expect(await readHistoryDocument(store, HISTORY_RUBRIC_PATH)).toBeNull();
    expect(await runHistorySweep({ historyId: history.id, ignoreWait: true })).toMatchObject({ itemCount: 1 });
    expect((await cursors()).size).toBe(1);
  });

  it('no standing facts are proposed from a file that could not be read', async () => {
    model.mockResolvedValue({ success: true, result: 'The quay is closed.' } as never);
    failReadsOf(HISTORY_STANDING_PATH, 'EACCES');
    await expect(planStandingProposal({
      history: (await repos().histories.findById(history.id))!, mountPointId: store, ownerName: 'Ferry', newFacts: ['The quay is closed.'],
      chat: null, origin: 'sweep', filedAt: '2026-11-20T09:00:00.000Z',
    })).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(model).not.toHaveBeenCalled();
  });

  it('a turn goes on without the facts, and the card is still shown', async () => {
    expect(await resolveStandingFacts({ projectId: project.id })).toEqual([expect.objectContaining({ facts: FACTS })]);
    failReadsOf(HISTORY_STANDING_PATH);
    expect(await resolveStandingFacts({ projectId: project.id })).toEqual([]);
    expect(await readHistoryView('project', project.id)).toMatchObject({ history: { id: history.id }, standingText: '' });
  });

  it('a frozen store is still read; one that no scan has opened holds nothing to read yet', async () => {
    await repos().docMountPoints.update(store, { enabled: false });
    const read = await readHistoryDocument(store, HISTORY_RUBRIC_PATH);
    if (mountType === 'filesystem') {
      // A folder store that is switched off and was never scanned is out of sight (S9.P33).
      expect(read).toBeNull();
      expect(await readHistoryView('project', project.id)).toMatchObject({ standingText: '', storeRefusal: expect.any(String) });
    } else {
      // Frozen: nothing is written into it, and it is read like any other (S9.P33).
      expect(read).toMatchObject({ content: expect.any(String) });
      expect(await readHistoryView('project', project.id)).toMatchObject({ storeRefusal: expect.any(String) });
    }
  });

  it('a store whose own row is damaged may hold the file, so it is not missing', async () => {
    getRawMountIndexDatabase()!.prepare("UPDATE doc_mount_points SET scanStatus = 'adrift' WHERE id = ?").run(store);
    mend = () => getRawMountIndexDatabase()!.prepare("UPDATE doc_mount_points SET scanStatus = 'idle' WHERE id = ?").run(store);
    await expect(readHistoryDocument(store, HISTORY_RUBRIC_PATH)).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  if (mountType === 'filesystem') {
    it('a file is not missing while the folder of its store is away', async () => {
      await fsp.rename(folder, `${folder}-away`);
      await expect(readHistoryDocument(store, HISTORY_RUBRIC_PATH)).rejects.toMatchObject({ code: 'READ_FAILED' });
      await expect(runHistorySweep({ historyId: history.id, ignoreWait: true })).rejects.toMatchObject({ code: 'READ_FAILED' });
      expect(model).not.toHaveBeenCalled();
    });
  }
});

/**
 * The first fix let the read throw, and a scene close that amends several
 * histories lost the proposals of all of them to one that could not be read,
 * after the model had been paid for the others.
 */
describe('a scene close that amends the standing facts of two histories', () => {
  const owners = {} as Record<'project' | 'group', { id: string; store: string; folder: string; name: string }>;
  let chatId: string;

  /** Each has its standing facts in a folder of its own. */
  const keep = async (kind: 'project' | 'group') => {
    const name = `${kind} ${crypto.randomUUID()}`;
    const { id } = await repos()[`${kind}s`].create({ name } as never);
    await startHistory(kind, id, { sweepEnabled: false });
    const store = (await resolveHistoryOwnerStore(kind, id))!.mountPointId;
    const folder = await fsp.mkdtemp(path.join(root, `${kind}-`));
    await fsp.mkdir(path.join(folder, 'Knowledge/History'), { recursive: true });
    await repos().docMountPoints.update(store, { mountType: 'filesystem', basePath: folder });
    await fsp.writeFile(path.join(folder, HISTORY_STANDING_PATH), `The facts of the ${kind}.`);
    owners[kind] = { id, store, folder, name };
  };
  const propose = async (...kinds: Array<'project' | 'group'>) => {
    const res = await handleSceneCloseStanding(new Request('http://localhost/api/v1/chats/x?action=scene-close-standing', {
      method: 'POST',
      body: JSON.stringify({ items: [{ lead: 'The quay', text: 'It closed.', scopes: kinds.map((kind) => ({ kind, id: owners[kind].id })), worldChange: 'The quay is closed.' }] }),
    }), chatId);
    return { status: res.status, body: await res.json() };
  };
  const askedAbout = () => model.mock.calls.map(([, messages]) => JSON.stringify(messages));

  beforeEach(async () => {
    model.mockReset();
    answersOne();
    model.mockResolvedValue({ success: true, result: 'The quay is closed.' } as never);
    await keep('project');
    await keep('group');
    chatId = (await repos().chats.create({ title: 'The quay', contextSummary: null, tags: [], participants: [SEAT] } as never)).id;
  });

  it.each([
    ['last, its folder away', ['project', 'group'], 'folder', 'The folder of its document store is beyond our reach; perhaps a drive has been unplugged.'],
    ['first, its folder away', ['group', 'project'], 'folder', 'The folder of its document store is beyond our reach; perhaps a drive has been unplugged.'],
    ['last, its disk failing', ['project', 'group'], 'disk', 'The file they are kept in declined to be read.'],
  ] as const)('loses only the proposal of the one that cannot be read, and names it (%s)', async (_what, order, fault, reason) => {
    if (fault === 'folder') await fsp.rename(owners.group.folder, `${owners.group.folder}-away`);
    else {
      const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
      jest.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
        if (!String(args[0]).includes(path.basename(owners.group.folder))) return real(...args);
        throw Object.assign(new Error(`EIO: i/o error, open '${String(args[0])}'`), { code: 'EIO', syscall: 'open' });
      }) as never);
    }

    const { status, body } = await propose(...order);

    expect(status).toBe(200);
    expect(body.proposals).toEqual([expect.objectContaining({ label: `Project: ${owners.project.name}`, current: 'The facts of the project.', baseMtime: expect.any(Number) })]);
    expect(body.unread).toEqual([{ scope: { kind: 'group', id: owners.group.id }, label: `Group: ${owners.group.name}`, reason }]);
    expect(askedAbout()).toEqual([expect.stringContaining('The facts of the project.')]);
  });

  describe.each(['project', 'group'] as const)('when Quilltap cannot read its own record of the %s', (kind) => {
    const other = kind === 'project' ? 'group' : 'project';
    it.each([
      ['fails to be read', () => { mend = instance.breakTable(`${kind}s`); }, "Quilltap's own record of it declined to open just now."],
      ['is damaged', () => {
        const set = (createdAt: unknown) => getRawDatabase()!.prepare(`UPDATE ${kind}s SET createdAt = ? WHERE id = ?`).run(createdAt, owners[kind].id);
        const { createdAt } = getRawDatabase()!.prepare(`SELECT createdAt FROM ${kind}s WHERE id = ?`).get(owners[kind].id) as { createdAt: string };
        set('never');
        mend = () => { set(createdAt); };
      }, "Quilltap's own record of it has suffered some calamity and can no longer be read."],
    ])('that %s, nothing is drafted from an empty text', async (_how, spoil, reason) => {
      spoil();

      const { status, body } = await propose('project', 'group');

      expect(status).toBe(200);
      expect(body.unread).toEqual([expect.objectContaining({ scope: { kind, id: owners[kind].id }, reason })]);
      expect(body.proposals).toEqual([expect.objectContaining({ current: `The facts of the ${other}.` })]);
      expect(askedAbout()).toEqual([expect.stringContaining(`The facts of the ${other}.`)]);
    });
  });

  it('asks no model when no history can be read', async () => {
    mend = instance.breakTable('histories');
    const { status, body } = await propose('project', 'group');
    expect(status).toBe(200);
    expect(body.proposals).toEqual([]);
    expect(body.unread.map((one: { reason: string }) => one.reason)).toEqual(Array(2).fill("Quilltap's own record of it declined to open just now."));
    expect(model).not.toHaveBeenCalled();
  });

  it('labels an owner by its name, whatever the name is', async () => {
    await repos().projects.update(owners.project.id, { name: 'Project' });
    expect((await propose('project')).body.proposals).toEqual([expect.objectContaining({ label: 'Project: Project' })]);
  });

  it('reads both files before it asks the model about either', async () => {
    model.mockImplementationOnce(async () => {
      await fsp.rename(owners.group.folder, `${owners.group.folder}-away`);
      return { success: true, result: 'The quay is closed.' } as never;
    });

    const { body } = await propose('project', 'group');

    expect(body.unread).toEqual([]);
    expect(body.proposals.map((p: { current: string }) => p.current)).toEqual(['The facts of the project.', 'The facts of the group.']);
  });
});
