/**
 * A scene close whose entry could not be filed to one of its histories
 * (refactor 5.1, S1.P7, L007). It reported success, and what was not filed was
 * never mentioned. A real instance: the stores are folders on disk, and a
 * failure is a folder that is away, a damaged table or a call that rejects.
 * No model is asked anything.
 */

// An ES module Jest cannot load; the chat route reaches it through the theme tools.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({
  ...jest.requireActual('@/lib/background-jobs/processor'),
  ensureProcessorRunning: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { HISTORY_FOLDER, HISTORY_STANDING_PATH } from '@/lib/history/entry';
import { startHistory } from '@/lib/history/manage';
import { readHistoryDocument, resolveHistoryOwnerStore } from '@/lib/history/store';
import { getRepositories } from '@/lib/repositories/factory';
import { handlePost } from '@/server/routes/v1/chats/[id]/handlers/post';

jest.setTimeout(60_000);

type Kind = 'project' | 'group';
type Item = { lead: string; text: string; witnessCharacterIds: string[]; scopes: Array<{ kind: Kind; id: string }>; worldChange?: string };

const AWAY = 'The folder of its document store is beyond our reach; perhaps a drive has been unplugged.';
const repos = () => getRepositories();
const at = (minute: number) => new Date(Date.UTC(2026, 10, 19, 9, minute)).toISOString();

let instance: RealInstance;
let root: string;
let odalys: string;
let mend: (() => void) | undefined;

beforeAll(async () => {
  instance = await startRealInstance('unfiled-histories', { template: true });
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'unfiled-histories-'));
  odalys = (await repos().characters.create({ name: 'Odalys Fenwright' } as never)).id;
  // Without a profile a close queues no memories, and says so.
  await repos().embeddingProfiles.create({ name: 'Reader', provider: 'BUILTIN', modelName: 'tfidf', isDefault: true, tags: [] } as never);
}, 240_000);
afterAll(async () => {
  await instance?.stop();
  if (root) await fsp.rm(root, { recursive: true, force: true });
});

const owners = {} as Record<Kind, { id: string; name: string; store: string; folder: string; historyId: string }>;
let chatId: string;
let lines: string[];

/** An owner that keeps a history, in a folder of its own. */
async function keep(kind: Kind, name: string): Promise<void> {
  const { id } = await repos()[`${kind}s`].create({ name } as never);
  const history = await startHistory(kind, id, { sweepEnabled: false });
  const store = (await resolveHistoryOwnerStore(kind, id))!.mountPointId;
  const folder = await fsp.mkdtemp(path.join(root, `${kind}-`));
  await fsp.mkdir(path.join(folder, HISTORY_FOLDER), { recursive: true });
  await repos().docMountPoints.update(store, { mountType: 'filesystem', basePath: folder });
  await fsp.writeFile(path.join(folder, HISTORY_STANDING_PATH), `The facts of the ${kind}.\n`);
  owners[kind] = { id, name, store, folder, historyId: history.id };
}

beforeEach(async () => {
  await keep('project', `Saltmarsh ${crypto.randomUUID()}`);
  await keep('group', `The Lamplighters ${crypto.randomUUID()}`);
  const seat = {
    id: crypto.randomUUID(), type: 'CHARACTER', characterId: odalys, controlledBy: 'llm', displayOrder: 0, isActive: true, status: 'active',
    createdAt: at(0), updatedAt: at(0),
  };
  chatId = (await repos().chats.create({
    title: 'The quay', contextSummary: null, tags: [], participants: [seat], projectId: owners.project.id,
  } as never)).id;
  lines = [];
  for (const minute of [1, 2]) {
    const id = crypto.randomUUID();
    lines.push(id);
    await repos().chats.addMessage(chatId, {
      id, type: 'message', role: 'ASSISTANT', participantId: seat.id, content: `Line ${minute}.`, attachments: [], createdAt: at(minute),
    } as never);
  }
});
afterEach(async () => {
  mend?.();
  mend = undefined;
  jest.restoreAllMocks();
});

async function post(action: string, body: object, chat = chatId): Promise<{ status: number; body: any }> {
  const request = new Request(`http://localhost/api/v1/chats/${chat}?action=${action}`, { method: 'POST', body: JSON.stringify(body) });
  const res = await handlePost(request, { repos: repos() } as never, chat);
  return { status: res.status, body: await res.json() };
}
const item = (kinds: Kind[], lead = 'The quay closed', more: Partial<Item> = {}): Item => ({
  lead, text: `${lead}, and nobody would say why.`, witnessCharacterIds: [], scopes: kinds.map((kind) => ({ kind, id: owners[kind].id })), ...more,
});
const close = (items: Item[], standing: object[] = []) => post('scene-close', { throughMessageId: lines[1], title: 'The quay', items, standing });
const refile = (sceneCloseId: string, chat?: string) => post('scene-close-refile', { sceneCloseId }, chat);

const goAway = (kind: Kind) => fsp.rename(owners[kind].folder, `${owners[kind].folder}-away`);
const comeBack = (kind: Kind) => fsp.rename(`${owners[kind].folder}-away`, owners[kind].folder);
/** The entry files on disk, oldest name first. */
const entryFiles = async (kind: Kind) =>
  (await fsp.readdir(path.join(owners[kind].folder, HISTORY_FOLDER))).filter((name) => /^\d{4}-/.test(name)).sort();
const entryRows = async (kind: Kind) => (await repos().historyFilings.findByHistoryId(owners[kind].historyId)).filter((row) => row.kind === 'entry');
const told = async () =>
  (await repos().chats.getMessages(chatId)).flatMap((m) => ('systemKind' in m && m.systemKind === 'scene-closed' ? [m.opaqueContent] : []));

describe('a close whose entry one history cannot take', () => {
  it('is kept, names that history, and says why', async () => {
    await goAway('group');

    const { status, body } = await close([item(['project', 'group'])]);

    expect(status).toBe(200);
    expect(body.entries).toEqual([{ scope: { kind: 'project', id: owners.project.id }, path: expect.any(String), itemCount: 1 }]);
    expect(body.failed).toEqual([{ scope: { kind: 'group', id: owners.group.id }, label: `Group: ${owners.group.name}`, reason: AWAY }]);
    expect(await repos().chatSceneCloses.findByChatId(chatId)).toHaveLength(1);
    // The room is told only of what was filed.
    expect(await told()).toEqual([`The scene "The quay" was closed. Filed: one item to the ${owners.project.name} history.`]);
  });

  it('names none when every history took its entry', async () => {
    const { body } = await close([item(['project', 'group'])]);
    expect(body).toMatchObject({ failed: [], standingFailed: [], sweepsUntold: false });
    expect(body.entries).toHaveLength(2);
  });

  it("gives the store's own reason when it is frozen", async () => {
    await repos().docMountPoints.update(owners.group.store, { enabled: false });
    const { body } = await close([item(['group'])]);
    expect(body.failed).toEqual([expect.objectContaining({ reason: expect.stringMatching(/the store is frozen\. Unfreeze it and try again\.$/) })]);
  });

  it.each([
    ['groups', (label: string) => label === 'Group', "Quilltap's own record of it declined to open just now."],
    ['history_filings', () => true, "Quilltap's own record of it declined to open just now."],
  ])('says so when the table %s cannot be read, and never in the driver\'s words', async (table, labelled, reason) => {
    mend = instance.breakTable(table);
    const { status, body } = await close([item(['group'])]);
    expect(status).toBe(200);
    expect(body.failed).toEqual([expect.objectContaining({ reason })]);
    expect(labelled(body.failed[0].label)).toBe(true);
  });

  it('gives a plain reason for a full disk, names no path, and leaves no blank file', async () => {
    const open = fsp.open.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    let made = 0;
    // The blank file is made; its text finds no room.
    jest.spyOn(fsp, 'open').mockImplementation((async (...args: unknown[]) => {
      const inStore = args[1] === 'wx' && String(args[0]).includes(path.basename(owners.group.folder));
      if (!inStore || ++made === 1) return open(...args);
      throw Object.assign(new Error(`ENOSPC: no space left on device, open '${String(args[0])}'`), { code: 'ENOSPC', syscall: 'open' });
    }) as never);

    const { body } = await close([item(['group'])]);

    expect(body.failed).toEqual([expect.objectContaining({ reason: 'Its document store declined to take the entry.' })]);
    expect(made).toBeGreaterThan(1);
    expect(await entryFiles('group')).toEqual([]);
  });
});

describe('filing a close again', () => {
  const closeWithGroupAway = async (items = [item(['project', 'group'])]) => {
    await goAway('group');
    const { body } = await close(items);
    await comeBack('group');
    return body.close.id as string;
  };

  it('files only what was not filed, and only once', async () => {
    const id = await closeWithGroupAway();

    const first = await refile(id);

    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      entries: [{ scope: { kind: 'group', id: owners.group.id }, path: `${HISTORY_FOLDER}/2026-11-19.md`, itemCount: 1 }],
      failed: [],
      sweepsUntold: false,
    });
    expect((await refile(id)).body).toEqual({ entries: [], failed: [], sweepsUntold: false });
    expect(await entryFiles('group')).toEqual(['2026-11-19.md']);
    expect(await entryFiles('project')).toEqual(['2026-11-19.md']);
    expect(await entryRows('group')).toEqual([expect.objectContaining({ sceneCloseId: id, origin: 'close', status: 'reviewed', itemCount: 1 })]);
    // The line in the chat was written once, at the close.
    expect(await told()).toHaveLength(1);

    // A refile neither reads nor writes the standing facts.
    expect((await readHistoryDocument(owners.group.store, HISTORY_STANDING_PATH))!.content).toBe('The facts of the group.\n');
  });

  it('files the same entry as the close would have', async () => {
    const id = await closeWithGroupAway();
    await refile(id);
    const read = async (kind: Kind) =>
      (await readHistoryDocument(owners[kind].store, `${HISTORY_FOLDER}/2026-11-19.md`))!.content.replace(/^filedAt: .*$/m, '');
    expect(await read('group')).toBe(await read('project'));
  });

  it('files once for two windows that ask at the same moment', async () => {
    const id = await closeWithGroupAway();
    const answers = await Promise.all([refile(id), refile(id)]);
    expect(answers.flatMap((answer) => answer.body.entries)).toHaveLength(1);
    expect(await entryFiles('group')).toHaveLength(1);
    expect(await entryRows('group')).toHaveLength(1);
  });

  it('names a history that still cannot take it', async () => {
    await goAway('group');
    const { body } = await close([item(['group'])]);
    expect((await refile(body.close.id)).body).toMatchObject({ entries: [], failed: [{ reason: AWAY }] });
  });

  it('does not bring back an entry that was filed and then deleted by hand', async () => {
    const { body } = await close([item(['group'])]);
    await fsp.rm(path.join(owners.group.folder, HISTORY_FOLDER, '2026-11-19.md'));
    expect((await refile(body.close.id)).body).toMatchObject({ entries: [], failed: [] });
    expect(await entryFiles('group')).toEqual([]);
  });

  it('leaves no file behind when the record of it cannot be written, so the next try makes one and not two', async () => {
    jest.spyOn(repos().historyFilings, 'create').mockRejectedValueOnce(Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' }));
    const { body } = await close([item(['group'])]);
    expect(body.failed).toEqual([expect.objectContaining({ reason: 'Its document store declined to take the entry.' })]);
    expect(await entryFiles('group')).toEqual([]);
    await refile(body.close.id);
    // One file, whichever free name it took: the index may not have caught up with the one taken back.
    expect(await entryFiles('group')).toHaveLength(1);
  });

  it('goes on where a long entry, filed in several files, broke off', async () => {
    const leads = Array.from({ length: 6 }, (_, i) => `Item ${i + 1}`);
    const long = leads.map((lead) => item(['group'], lead, { text: 'The tide came in again. '.repeat(120) }));
    const create = repos().historyFilings.create.bind(repos().historyFilings);
    let made = 0;
    jest.spyOn(repos().historyFilings, 'create').mockImplementation(async (...args) => {
      if (++made === 2) throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' });
      return create(...args);
    });
    const { body } = await close(long);
    expect(body.entries).toHaveLength(1);
    expect(body.failed).toHaveLength(1);

    await refile(body.close.id);

    const rows = (await entryRows('group')).sort((a, b) => a.path!.localeCompare(b.path!));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.flatMap((row) => row.leads).sort()).toEqual(leads);
    expect(await entryFiles('group')).toHaveLength(rows.length);
  });

  it('knows only a close of its own chat', async () => {
    const id = await closeWithGroupAway();
    const other = (await repos().chats.create({ title: 'The mill', contextSummary: null, tags: [], participants: [] } as never)).id;
    const gone = 'That close is no longer in this chat\'s ledger, so there is nothing to file from it.';
    for (const answer of [await refile(id, other), await refile(crypto.randomUUID())]) {
      expect(answer).toMatchObject({ status: 404, body: { error: gone } });
    }
    expect(await entryRows('group')).toEqual([]);
  });

  it('has nothing to file for a dismissed stretch', async () => {
    const { body } = await post('scene-close', { throughMessageId: lines[1], title: '', dismiss: true, items: [] });
    expect(await refile(body.close.id)).toMatchObject({ status: 200, body: { entries: [], failed: [] } });
  });
});

describe('the standing facts at a close', () => {
  const amend = async (baseMtime: number) =>
    close([item(['group'], 'The quay closed', { worldChange: 'The quay is closed.' })], [
      { scope: { kind: 'group', id: owners.group.id }, text: 'The quay is closed.', baseMtime },
    ]);
  const base = async () => (await readHistoryDocument(owners.group.store, HISTORY_STANDING_PATH))!.mtime;

  it('are said to be out of reach, and not to have changed, when their file cannot be read', async () => {
    const mtime = await base();
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    jest.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (!String(args[0]).endsWith('standing.md')) return real(...args);
      throw Object.assign(new Error(`EIO: i/o error, open '${String(args[0])}'`), { code: 'EIO', syscall: 'open' });
    }) as never);

    const { body } = await amend(mtime);

    expect(body).toMatchObject({ failed: [], standingAccepted: 0, standingConflicts: [] });
    expect(body.standingFailed).toEqual([
      { scope: { kind: 'group', id: owners.group.id }, label: `Group: ${owners.group.name}`, reason: 'The file they are kept in declined to be read.' },
    ]);
  });

  it("are refused in the store's own words when it is frozen", async () => {
    const mtime = await base();
    await repos().docMountPoints.update(owners.group.store, { enabled: false });
    const { body } = await amend(mtime);
    expect(body).toMatchObject({ standingConflicts: [], standingFailed: [{ reason: expect.stringMatching(/the store is frozen\. Unfreeze it and try again\.$/) }] });
  });

  it('are written, whatever becomes of the row that notes it', async () => {
    const create = repos().historyFilings.create.bind(repos().historyFilings);
    jest.spyOn(repos().historyFilings, 'create').mockImplementation(async (row, ...rest) => {
      if (row.kind === 'standing-proposal') throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' });
      return create(row, ...rest);
    });
    const { body } = await amend(await base());
    expect(body).toMatchObject({ standingAccepted: 1, standingConflicts: [], standingFailed: [] });
    expect((await readHistoryDocument(owners.group.store, HISTORY_STANDING_PATH))!.content).toBe('The quay is closed.\n');
  });

  it('are said to have changed when they did', async () => {
    const { body } = await amend((await base()) - 5000);
    expect(body).toMatchObject({ standingAccepted: 0, standingConflicts: [`group:${owners.group.id}`], standingFailed: [] });
  });
});

describe('a step after the close is stored', () => {
  it('that cannot tell the sweeps is reported, and is done by the next try', async () => {
    mend = instance.breakTable('history_sweep_cursors');
    const { status, body } = await close([item(['project'])]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ failed: [], sweepsUntold: true });

    mend();
    mend = undefined;
    expect((await refile(body.close.id)).body).toEqual({ entries: [], failed: [], sweepsUntold: false });
    expect(await repos().historySweepCursors.findByChatId(chatId)).toEqual([
      expect.objectContaining({ historyId: owners.project.historyId, lastMessageId: lines[1] }),
    ]);
  });

  it('that cannot queue the memories says so, and does not fail the close', async () => {
    mend = instance.breakTable('background_jobs');
    const { status, body } = await close([item(['project'], 'The quay closed', { witnessCharacterIds: [odalys] })]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ failed: [], memoriesQueued: false, memoryNote: expect.stringContaining('could not be put in the queue') });
  });
});
