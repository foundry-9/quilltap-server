/**
 * Somebody else changes a letter while it is being marked as announced, or posts one
 * at the same moment (refactor 5.1, S2.P2, L047). The mark used to write the whole text
 * it had read, so a letter discarded meanwhile came back, and an edit was undone. In an
 * autonomous room that is the whole rest of the turn, because the job child's writes are
 * made when it ends. And a letter was written at a free name without asking whether it
 * still was one.
 */

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { applyJob, asPerson, runJob } from '../../../helpers/job-replay';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { moveDatabaseDocument, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { deliverLetter, discardLetter, listMailbox, markAlerted } from '@/lib/post-office/mailbox';
import { asToolCall } from '@/lib/process/tool-call';
import { getRepositories } from '@/lib/repositories/factory';
import { executeReadMailTool } from '@/lib/tools/handlers/read-mail-handler';

jest.setTimeout(60_000);

const TOBIAS = 'postal-tobias';
const TOBIAS_SEAT = '5c3b0f6a-2d7e-4f31-9a8b-1c2d3e4f5a6b';
const SENT = '2026-06-14T18:22:05.123Z';
const AT = `Mail/${Date.parse(SENT)}-from-tobias.md`;
const repos = () => getRepositories();

let instance: RealInstance;
let counter = 0;
let reader: { id: string; name: string; seat: string };
let vaultId: string;
let chatId: string;

beforeAll(async () => {
  instance = await startRealInstance('letters-while-others-write', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });
afterEach(() => { jest.restoreAllMocks(); });

beforeEach(async () => {
  counter += 1;
  const name = `Marguerite ${counter}`;
  const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name } as never);
  reader = { id, name, seat: crypto.randomUUID() };
  vaultId = (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
  chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The pier', tags: [], chatType: 'autonomous',
    participants: [{
      id: reader.seat, type: 'CHARACTER', characterId: id, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true,
      createdAt: SENT, updatedAt: SENT,
    }],
  } as never)).id;
});

const post = (body: string, over: object = {}) => deliverLetter({
  recipientVaultId: vaultId, fromName: 'Tobias', fromCharacterId: TOBIAS, sentAt: SENT, body, inReplyTo: null, ...over,
});
const letters = async () => (await listMailbox(vaultId))
  .map(({ path, body, alerted }) => ({ path, body, alerted })).sort((a, b) => a.path.localeCompare(b.path));
const textAt = async (path: string) => (await readDatabaseDocument(vaultId, path)).content;

/** A time the store can tell from the last one: it keeps milliseconds. */
async function later(): Promise<void> {
  const now = Date.now();
  while (Date.now() <= now) await new Promise((resolve) => setTimeout(resolve, 1));
}
/** What a person saves over a letter. */
async function save(path: string, change: (text: string) => string): Promise<string> {
  await later();
  const text = change(await textAt(path));
  await writeDatabaseDocument(vaultId, path, text);
  return text;
}

/** What anybody was told of work that was not saved. */
const notes = async () => (await repos().chats.getMessages(chatId)).flatMap((m) => {
  const { systemKind, systemSender, opaqueContent, targetParticipantIds } = m as unknown as Record<string, unknown>;
  return systemKind === 'edit-refused' ? [{ from: systemSender, to: targetParticipantIds, text: opaqueContent as string }] : [];
});

const JOB = { jobType: 'AUTONOMOUS_ROOM_TURN' as const };
/** The character reads her letter in an autonomous turn; the turn has not ended. */
async function readInTurn(path: string) {
  const { result, writes } = await runJob(() => asToolCall({ tool: 'read_mail', callerId: reader.seat }, () =>
    executeReadMailTool({ letter: path }, { userId: SINGLE_USER_ID, chatId, characterId: reader.id })), JOB);
  expect(result).toMatchObject({ success: true });
  expect(writes.length).toBeGreaterThan(0);
  return writes;
}
const end = (writes: Awaited<ReturnType<typeof readInTurn>>) => applyJob(writes, { ...JOB, chatId });

describe('a letter read in an autonomous turn', () => {
  it('is marked when the turn ends', async () => {
    const { path } = await post('The boat leaves at six.');
    await end(await readInTurn(path));
    expect(await letters()).toEqual([{ path: AT, body: 'The boat leaves at six.', alerted: true }]);
    expect(await notes()).toEqual([]);
  });

  it('stays gone when it was discarded before the turn ended, and nobody is told of it', async () => {
    const { path } = await post('The boat leaves at six.');
    const writes = await readInTurn(path);
    expect(await discardLetter(vaultId, path)).toBe(true);
    await end(writes);
    expect(await letters()).toEqual([]);
    expect(await notes()).toEqual([]);
  });

  it('is not left behind at its old path when it was renamed before the turn ended', async () => {
    const { path } = await post('The boat leaves at six.');
    const writes = await readInTurn(path);
    await moveDatabaseDocument(vaultId, path, 'Mail/kept.md');
    await end(writes);
    expect((await letters()).map((l) => l.path)).toEqual(['Mail/kept.md']);
    expect(await notes()).toEqual([]);
  });

  it('keeps an edit made before the turn ended, and is marked too', async () => {
    const { path } = await post('The boat leaves at six.');
    const writes = await readInTurn(path);
    await save(path, (text) => text.replace('six', 'seven'));
    await end(writes);
    expect(await letters()).toEqual([{ path, body: 'The boat leaves at seven.', alerted: true }]);
  });

  it.each([
    ['an ordinary letter', {}],
    // Closed to characters, so the operator would read its path and its store in a note of his own.
    ['a letter for a disguise', { forDisguise: { disguiseId: 'd-1', disguiseName: 'The Lamplighter', recipientCharacterId: 'c-1' } }],
  ])('is left as a person made it when the mark cannot be put on it, and nobody is told: %s', async (_case, over) => {
    const { path } = await post('The boat leaves at six.', over);
    const writes = await readInTurn(path);
    const edited = await save(path, (text) => text.replace('alerted: false', 'alerted: later'));
    await end(writes);
    expect(await textAt(path)).toBe(edited);
    expect(await notes()).toEqual([]);
  });

  it('is left unmarked when the vault is switched off before the turn ended, and nobody is told', async () => {
    const { path } = await post('The boat leaves at six.');
    const writes = await readInTurn(path);
    await repos().docMountPoints.update(vaultId, { enabled: false } as never);
    await end(writes);
    expect(await letters()).toEqual([{ path, body: 'The boat leaves at six.', alerted: false }]);
    expect(await notes()).toEqual([]);
  });
});

describe('a letter marked in the server', () => {
  /** Do `act` once, between the read of the letter and the store's own write. */
  function beforeTheWrite(act: () => Promise<unknown>): void {
    const links = repos().docMountFileLinks;
    const real = links.linkDocumentContent.bind(links) as (input: unknown) => Promise<never>;
    let done = false;
    jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: unknown) => {
      if (!done) { done = true; await act(); }
      return real(input);
    }) as never);
  }

  it('stays gone when it was discarded between the read and the write', async () => {
    const { path } = await post('The boat leaves at six.');
    beforeTheWrite(() => discardLetter(vaultId, path));
    expect(await markAlerted(vaultId, path)).toBe(false);
    expect(await letters()).toEqual([]);
  });

  it('keeps an edit made between the read and the write, and is marked too', async () => {
    const { path } = await post('The boat leaves at six.');
    beforeTheWrite(() => save(path, (text) => text.replace('six', 'seven')));
    expect(await markAlerted(vaultId, path)).toBe(true);
    expect(await letters()).toEqual([{ path, body: 'The boat leaves at seven.', alerted: true }]);
  });

  it('can still be read when the mark cannot be made, its text being unreadable by then', async () => {
    const { path } = await post('The boat leaves at six.');
    let reads = 0;
    const { hits, result } = await whileReadsFail(
      getRawMountIndexDatabase()!,
      (sql) => /FROM "?doc_mount_documents|JOIN doc_mount_documents/i.test(sql) && ++reads > 1,
      () => executeReadMailTool({ letter: path }, { userId: SINGLE_USER_ID, chatId, characterId: reader.id }));
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: true, text: expect.stringContaining('The boat leaves at six.') });
    expect(await letters()).toEqual([{ path, body: 'The boat leaves at six.', alerted: false }]);
  });
});

describe('two letters of one sender in the same millisecond', () => {
  const bodies = async () => (await letters()).map((l) => l.body).sort();

  it('both arrive when they are delivered at once', async () => {
    await Promise.all([post('One.'), post('Two.')]);
    expect(await bodies()).toEqual(['One.', 'Two.']);
  });

  it('both arrive when one turn sends them', async () => {
    const { writes } = await runJob(async () => { await post('One.'); await post('Two.'); }, JOB);
    await end(writes);
    expect(await bodies()).toEqual(['One.', 'Two.']);
    expect(await notes()).toEqual([]);
  });

  it('are not one over the other when the second came before the turn ended, and its sender alone is told', async () => {
    const { writes } = await runJob(() => asToolCall({ tool: 'send_mail', callerId: TOBIAS_SEAT }, async () => {
      const sent = await post('From the turn.');
      await asPerson(() => post('Meanwhile.'));
      return sent;
    }), JOB);
    await end(writes);
    expect(await bodies()).toEqual(['Meanwhile.']);
    const told = await notes();
    expect(told).toEqual([{ from: 'suparna', to: [TOBIAS_SEAT], text: expect.stringContaining(`the letter to ${reader.name} was not delivered`) }]);
    expect(told[0].text).not.toMatch(/Mail\/|from-tobias|stopped taking changes|Do not try again/);
  });
});
