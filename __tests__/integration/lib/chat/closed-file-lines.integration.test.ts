/**
 * Which lines of a chat are marked as having drawn on a file closed to embedding
 * (`embed: false`), and what is made of a marked line. Real turns, the real doc tools
 * and repositories; the model is a script, and so is the embedding provider.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// ES modules the turn's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({ renderMarkdownHtml: async (text: string) => text, markdownFallbackHtml: (text: string) => text }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(async () => ({ embedding: new Float32Array([1, 0, 0, 0]), model: 'm', dimensions: 4, provider: 'OLLAMA' })),
}));
/** What the model answers next: words, and the tools it calls before them. */
interface Answer { text: string; calls?: Array<{ name: string; arguments: Record<string, unknown> }> }
let answers: Answer[] = [];
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: async function* () {
    const answer = answers.shift() ?? { text: 'Quite so.' };
    yield { content: answer.text };
    yield { done: true, usage: { totalTokens: 1 }, rawResponse: { calls: answer.calls ?? [] } };
  },
}));
jest.mock('@/lib/chat/tool-executor', () => ({
  ...jest.requireActual('@/lib/chat/tool-executor'),
  detectToolCalls: (response: { calls?: unknown[] } | null) => response?.calls ?? [],
}));

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleConversationRender } from '@/lib/background-jobs/handlers/conversation-render';
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { formatAutosaveNotification } from '@/lib/doc-edit/unified-diff';
import { deleteDatabaseDocument, moveDatabaseDocument, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { getRepositories } from '@/lib/repositories/factory';
import type { MessageEvent } from '@/lib/schemas/types';
import { handleBrahmaConsoleMessage } from '@/lib/services/brahma-console/orchestrator.service';
import { conversationChunkEmbeddingText } from '@/lib/scriptorium/chunk-embedding-text';
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service';
import { regenerateMessageAsSwipe } from '@/lib/services/chat-message/regenerate-swipe.service';
import { handleWriteDocument } from '@/server/routes/v1/chats/[id]/actions/documents';
import { handleRunTool } from '@/server/routes/v1/chats/[id]/actions/run-tool';

const SECRET = 'The brass key is under the third stair.';
const CLOSED = `---\nembed: false\n---\n\n# Keys\n\n${SECRET}\n`;
const OPEN = '# Tea\n\nThe kettle is blue.\n';

let instance: RealInstance;
let profileId: string;
let ada: { id: string; characterDocumentMountPointId?: string | null };
let projectId: string;
let basil: { id: string; characterDocumentMountPointId?: string | null };
const folders: string[] = [];
const repos = () => getRepositories();
const seat = (characterId: string, controlledBy: 'llm' | 'user' = 'llm', displayOrder = 0) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, displayOrder, isActive: true, status: 'active',
  connectionProfileId: controlledBy === 'llm' ? profileId : null, hasHistoryAccess: true,
  createdAt: new Date(Date.now() - 1000).toISOString(), updatedAt: new Date().toISOString(),
});
const chatOf = async (participants: object[], over: object = {}) => {
  const chat = await repos().chats.create({ title: 'The Landing', participants, tags: [], contextSummary: null, projectId, ...over } as never);
  await repos().chats.setOpeningState(chat.id, 'done');
  return chat;
};
const send = async (chatId: string, options: object) =>
  new Response(await handleSendMessage(repos(), chatId, SINGLE_USER_ID, options as never)).text();
const linesOf = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((m): m is MessageEvent => m.type === 'message');
/** The marks of a chat's spoken lines and tool rows, by their words. */
const marksOf = async (chatId: string) => Object.fromEntries((await linesOf(chatId))
  .filter((m) => !m.systemSender)
  .map((m) => [m.role === 'TOOL' ? `tool ${JSON.parse(m.content).toolName}` : m.content, m.drewOnClosedFile === true]));
const reads = (file: string, text = 'One moment.'): Answer =>
  ({ text, calls: [{ name: 'doc_read_file', arguments: { mount_point: 'self', path: file } }] });
const embeddedTexts = () => jest.mocked(generateEmbeddingForUser).mock.calls.map(([text]) => text);

beforeAll(async () => {
  instance = await startRealInstance('closed-file-lines', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  const key = await repos().connections.createApiKey({
    label: 'Bench key', provider: 'OPENAI', key_value: 'not-a-key', isActive: true, lastUsed: null,
  } as never);
  profileId = (await repos().connections.create({
    name: 'Bench', provider: 'OPENAI', modelName: 'bench', isDefault: true, apiKeyId: key.id, parameters: {}, tags: [],
  } as never)).id;
  // A chat is offered the doc tools when its project has a store.
  projectId = (await repos().projects.create({ name: 'The House', state: {}, allowAnyCharacter: true } as never)).id;
  ada = await repos().characters.create({ name: 'Ada' } as never);
  basil = await repos().characters.create({ name: 'Basil' } as never);
  for (const { characterDocumentMountPointId: vault } of [ada, basil]) {
    await writeDatabaseDocument(vault!, 'Knowledge/keys.md', CLOSED);
    await writeDatabaseDocument(vault!, 'Knowledge/tea.md', OPEN);
  }
}, 240_000);
afterAll(async () => {
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});
beforeEach(() => {
  answers = [];
  jest.mocked(generateEmbeddingForUser).mockClear();
});

describe('a turn in which a document tool gives out a file', () => {
  it('that is closed: the tool row and the reply are marked, the person\'s line is not, and the next turn starts clean', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [reads('Knowledge/keys.md'), { text: 'It is under a stair.' }];
    await send(chat.id, { content: 'Where is the key?' });
    expect(await marksOf(chat.id)).toEqual({
      'Where is the key?': false, 'One moment.It is under a stair.': true, 'tool doc_read_file': true,
    });

    answers = [{ text: 'As I said, under the stair.' }];
    await send(chat.id, { content: 'Thank you.' });
    expect(await marksOf(chat.id)).toMatchObject({ 'Thank you.': false, 'As I said, under the stair.': false });
    // The second turn's recall searched on no marked line.
    expect(embeddedTexts().filter((text) => /stair/.test(text))).toEqual([]);
  });

  it('that is open: nothing is marked', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [reads('Knowledge/tea.md'), { text: 'It is blue.' }];
    await send(chat.id, { content: 'And the kettle?' });
    expect(Object.values(await marksOf(chat.id))).toEqual([false, false, false]);
  });

  it.each([
    ['doc_read_heading', { mount_point: 'self', path: 'Knowledge/keys.md', heading: 'Keys' }],
    ['doc_read_frontmatter', { mount_point: 'self', path: 'Knowledge/keys.md' }],
  ])('%s marks as doc_read_file does', async (name, args) => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: '', calls: [{ name, arguments: args }] }, { text: 'So it is.' }];
    await send(chat.id, { content: 'Look again.' });
    expect(await marksOf(chat.id)).toEqual({ 'Look again.': false, 'So it is.': true, [`tool ${name}`]: true });
  });

  it('one closed file among several calls of one answer is enough', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: '', calls: [...reads('Knowledge/tea.md').calls!, ...reads('Knowledge/keys.md').calls!] }, { text: 'Both, then.' }];
    await send(chat.id, { content: 'Look at both.' });
    expect(await marksOf(chat.id)).toMatchObject({ 'Both, then.': true });
  });

  it('an edit of a closed file marks too, and the Librarian\'s note that quotes it', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(ada.characterDocumentMountPointId!, 'Knowledge/diary.md', CLOSED);
    answers = [
      { text: '', calls: [{ name: 'doc_str_replace', arguments: { mount_point: 'self', path: 'Knowledge/diary.md', find: 'third', replace: 'fourth' } }] },
      { text: 'Done.' },
    ];
    await send(chat.id, { content: 'It moved.' });
    const lines = await linesOf(chat.id);
    const note = lines.find((m) => m.systemSender === 'librarian' && m.content.includes('fourth stair'));
    expect(note?.drewOnClosedFile).toBe(true);
    expect(await marksOf(chat.id)).toMatchObject({ 'It moved.': false, 'Done.': true });
  });

  it('a file whose entry cannot be read counts as closed', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(ada.characterDocumentMountPointId!, 'Knowledge/odd.md', OPEN);
    const set = (value: unknown) => getRawMountIndexDatabase()!
      .prepare("UPDATE doc_mount_file_links SET allowEmbed = ? WHERE mountPointId = ? AND relativePath = 'Knowledge/odd.md'").run(value, ada.characterDocumentMountPointId);
    // Damaged between the tool's own gate and the question: the gate is asked first.
    const findLink = repos().docMountFileLinks.findByMountPointAndPath.bind(repos().docMountFileLinks);
    let asked = 0;
    const spy = jest.spyOn(repos().docMountFileLinks, 'findByMountPointAndPath').mockImplementation(async (id, file) => {
      if (/odd\.md$/.test(file) && ++asked > 1) set('maybe');
      return findLink(id, file);
    });
    answers = [reads('Knowledge/odd.md'), { text: 'Blue.' }];
    await send(chat.id, { content: 'What does it say?' });
    spy.mockRestore();
    set(1);
    expect(asked).toBeGreaterThan(1);
    expect(await marksOf(chat.id)).toMatchObject({ 'One moment.Blue.': true });
  });

  it('a file on disk closed since the last scan is closed', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'closed-file-lines-'));
    folders.push(folder);
    await fs.writeFile(path.join(folder, 'note.md'), OPEN);
    const store = await repos().docMountPoints.create({
      name: 'The Hall Desk', basePath: folder, mountType: 'filesystem', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never);
    await scanMountPoint(store);
    await repos().projectDocMountLinks.link(projectId, store.id);
    await fs.writeFile(path.join(folder, 'note.md'), CLOSED);

    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: '', calls: [{ name: 'doc_grep', arguments: { query: 'brass key', mount_point: 'The Hall Desk' } }] }, { text: 'Found.' }];
    await send(chat.id, { content: 'Search for it.' });
    expect((await linesOf(chat.id)).find((m) => m.role === 'TOOL')?.content).toContain('third stair');
    expect(await marksOf(chat.id)).toMatchObject({ 'Found.': true, 'tool doc_grep': true });
  });
});

describe('the note of a save in Document Mode', () => {
  const MOVED = SECRET.replace('third', 'fourth');
  const PLAIN = `# Keys\n\n${SECRET}\n`;
  let desk: string;
  const regenerate = async (chatId: string, content: string) => {
    const allMessages = await linesOf(chatId);
    return regenerateMessageAsSwipe({
      repos: repos(), userId: SINGLE_USER_ID, chat: (await repos().chats.findById(chatId))!,
      targetMessage: allMessages.find((m) => m.content === content)!, allMessages, memories: 'keep',
    });
  };
  /** Save as the pane does: `from` is the text it last saved, and the note quotes what changed. */
  const save = async (chatId: string, filePath: string, from: string, to: string, more: object = {}): Promise<MessageEvent> => {
    const mtime = 'createOnly' in more ? undefined : (await readDatabaseDocument(desk, filePath).catch(() => null))?.mtime;
    const response = await handleWriteDocument(new Request('http://localhost/', {
      method: 'POST',
      body: JSON.stringify({
        filePath, scope: 'document_store', mountPoint: desk, content: to, mtime, diffContent: formatAutosaveNotification(from, to, filePath), ...more,
      }),
    }), chatId, { user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() } as never);
    expect(response.status).toBe(200);
    const note = (await linesOf(chatId)).findLast((m) => m.systemSender === 'librarian')!;
    expect([note.systemKind, note.targetParticipantIds ?? null]).toEqual(['saved', null]);
    return note;
  };

  beforeAll(async () => {
    desk = (await repos().docMountPoints.create({
      name: 'The Writing Desk', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id;
    await repos().projectDocMountLinks.link(projectId, desk);
  });

  it.each([
    ['a file that is closed', CLOSED, CLOSED.replace('third', 'fourth'), true],
    ['a file that the save opens', CLOSED, PLAIN, true],
    ['a file that the save closes', PLAIN, CLOSED, true],
    ['a file that is open', PLAIN, PLAIN.replace('third', 'fourth'), false],
  ])('%s', async (_name, from, to, marked) => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(desk, 'keys.md', from);
    const note = await save(chat.id, 'keys.md', from, to);
    expect(note.content).toContain('stair');
    expect(note.drewOnClosedFile === true).toBe(marked);
  });

  it('a file whose record alone closes it, when the save opens it', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(desk, 'renamed.md', CLOSED);
    await moveDatabaseDocument(desk, 'renamed.md', 'renamed.txt');
    expect((await save(chat.id, 'renamed.txt', CLOSED, PLAIN)).drewOnClosedFile).toBe(true);
  });

  it('a file whose record cannot be read counts as closed', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(desk, 'odd.md', PLAIN);
    getRawMountIndexDatabase()!.prepare("UPDATE doc_mount_file_links SET allowEmbed = 'maybe' WHERE mountPointId = ? AND relativePath = 'odd.md'").run(desk);
    expect((await save(chat.id, 'odd.md', PLAIN, `${PLAIN}More.\n`)).drewOnClosedFile).toBe(true);
  });

  it('a file that is no longer there, or a copy under a new name, counts as closed: its old text cannot be asked about', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await writeDatabaseDocument(desk, 'gone.md', CLOSED);
    await deleteDatabaseDocument(desk, 'gone.md');
    expect((await save(chat.id, 'gone.md', CLOSED, PLAIN)).drewOnClosedFile).toBe(true);
    expect((await save(chat.id, 'copy.md', CLOSED, PLAIN, { createOnly: true })).drewOnClosedFile).toBe(true);
  });

  it('is not in the text that is embedded, and stays in the stored chunk', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'Good day.' }];
    await send(chat.id, { content: 'Hello.' });
    await writeDatabaseDocument(desk, 'chunked.md', CLOSED);
    await save(chat.id, 'chunked.md', CLOSED, CLOSED.replace(SECRET, MOVED));
    await handleConversationRender({ id: crypto.randomUUID(), payload: { chatId: chat.id } } as never);
    const chunks = await repos().conversationChunks.findByChatId(chat.id);
    expect(chunks.map((c) => c.content).join('\n')).toContain('fourth stair');
    for (const chunk of chunks) expect((await conversationChunkEmbeddingText(chunk)).text).not.toMatch(/(third|fourth) stair/);
  });

  it('does not mark the replies after it, new or written again', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'Good day.' }];
    await send(chat.id, { content: 'Hello.' });
    await writeDatabaseDocument(desk, 'after.md', CLOSED);
    expect((await save(chat.id, 'after.md', CLOSED, CLOSED.replace(SECRET, MOVED))).drewOnClosedFile).toBe(true);
    answers = [{ text: 'I see it moved.' }, { text: 'So it moved.' }];
    await send(chat.id, { continueMode: true });
    await regenerate(chat.id, 'I see it moved.');
    expect(await marksOf(chat.id)).toEqual({ 'Hello.': false, 'Good day.': false, 'I see it moved.': false, 'So it moved.': false });
  });

  it.each([
    ['read', { name: 'doc_read_file', arguments: { path: 'both.md' } }],
    ['edit', { name: 'doc_str_replace', arguments: { path: 'both.md', find: 'fourth', replace: 'fifth' } }],
  ])('a character\'s own %s of the file still marks the replies after it, new or written again', async (_act, call) => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'Good day.' }];
    await send(chat.id, { content: 'Hello.' });
    await writeDatabaseDocument(desk, 'both.md', CLOSED);
    await save(chat.id, 'both.md', CLOSED, CLOSED.replace(SECRET, MOVED));
    answers = [{ text: '', calls: [{ ...call, arguments: { mount_point: 'The Writing Desk', ...call.arguments } }] }, { text: 'I looked.' }];
    await send(chat.id, { continueMode: true });
    answers = [{ text: 'And again.' }, { text: 'Once more.' }];
    await send(chat.id, { continueMode: true });
    await regenerate(chat.id, 'And again.');
    expect(await marksOf(chat.id)).toMatchObject({ 'Good day.': false, 'I looked.': true, 'And again.': true, 'Once more.': true });
  });
});

describe('the Librarian\'s note of a character\'s own change', () => {
  it.each([
    ['doc_write_file, a new file', { name: 'doc_write_file', arguments: { content: CLOSED } }, false],
    ['doc_write_file, over a file', { name: 'doc_write_file', arguments: { content: `# Keys\n\n${SECRET}\n` } }, true],
    ['doc_str_replace', { name: 'doc_str_replace', arguments: { find: 'embed: false', replace: 'embed: true' } }, true],
    ['doc_insert_text', { name: 'doc_insert_text', arguments: { content: 'Mind the cat.', position: { at: 'end' } } }, true],
    ['doc_update_frontmatter', { name: 'doc_update_frontmatter', arguments: { updates: { embed: true } } }, true],
    ['doc_update_heading', { name: 'doc_update_heading', arguments: { heading: 'Keys', content: 'Under the fourth stair.' } }, true],
  ])('%s: marked', async (_name, call, exists) => {
    const chat = await chatOf([seat(ada.id)]);
    const file = `Knowledge/${crypto.randomUUID()}.md`;
    if (exists) await writeDatabaseDocument(ada.characterDocumentMountPointId!, file, CLOSED);
    answers = [
      { text: '', calls: [{ ...call, arguments: { mount_point: 'self', path: file, ...call.arguments } }] },
      { text: 'Done.' },
    ];
    await send(chat.id, { content: 'Go on.' });
    const note = (await linesOf(chat.id)).find((m) => m.systemSender === 'librarian');
    expect(note?.systemKind).toBe(exists ? 'edited-by-character' : 'created-by-character');
    expect(note?.drewOnClosedFile).toBe(true);
  });
});

describe('the turn goes on', () => {
  it('a character that speaks after the reading one is marked, and one that spoke before is not', async () => {
    const [first, second] = [seat(ada.id), seat(basil.id, 'llm', 1)];
    const chat = await chatOf([first, second]);
    await repos().chats.addMessage(chat.id, {
      id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'Speak, both.', attachments: [], createdAt: new Date().toISOString(),
    } as never);
    answers = [{ text: 'Basil opens.' }];
    await send(chat.id, { continueMode: true, respondingParticipantId: second.id, chainDepth: 99 });
    const before = (await linesOf(chat.id)).map((m) => m.id);
    answers = [reads('Knowledge/keys.md', ''), { text: 'Ada has read it.' }, { text: 'Then let us look.' }];
    await send(chat.id, { continueMode: true, respondingParticipantId: first.id });
    answers = [{ text: 'Let us.' }];
    await send(chat.id, { continueMode: true, respondingParticipantId: second.id });

    const after = (await linesOf(chat.id)).filter((m) => !before.includes(m.id) && !m.systemSender);
    expect(after.length).toBeGreaterThan(2);
    expect(after.every((m) => m.drewOnClosedFile === true)).toBe(true);
    expect((await linesOf(chat.id)).filter((m) => before.includes(m.id)).some((m) => m.drewOnClosedFile)).toBe(false);
  });

  it('a reply written again in a marked turn is marked, and one in another turn is not', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'Good day.' }];
    await send(chat.id, { content: 'Hello.' });
    answers = [reads('Knowledge/keys.md', ''), { text: 'Under a stair.' }];
    await send(chat.id, { content: 'The key?' });
    const regenerate = async (content: string) => {
      const allMessages = await linesOf(chat.id);
      return regenerateMessageAsSwipe({
        repos: repos(), userId: SINGLE_USER_ID, chat: (await repos().chats.findById(chat.id))!,
        targetMessage: allMessages.find((m) => m.content === content)!, allMessages, memories: 'keep',
      });
    };
    answers = [{ text: 'Good morning.' }, { text: 'Look by the stair.' }];
    await regenerate('Good day.');
    await regenerate('Under a stair.');
    expect(await marksOf(chat.id)).toMatchObject({ 'Good morning.': false, 'Look by the stair.': true });
  });

  it('a tool the operator runs by hand marks its row, and the reply that follows in the turn', async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'Yes?' }];
    await send(chat.id, { content: 'Ada.' });
    await handleRunTool(new Request('http://localhost/', {
      method: 'POST', body: JSON.stringify({ toolName: 'doc_read_file', arguments: { mount_point: 'self', path: 'Knowledge/keys.md' }, private: false }),
    }), chat.id, { user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() } as never);
    const row = (await linesOf(chat.id)).find((m) => m.systemKind === 'tool-run');
    expect(row).toMatchObject({ drewOnClosedFile: true });
    answers = [{ text: 'I see.' }];
    await send(chat.id, { continueMode: true });
    expect(await marksOf(chat.id)).toMatchObject({ 'Yes?': false, 'I see.': true });
  });

  it('in an autonomous room each reply is a turn of its own, and the mark is on the write the job hands over', async () => {
    const [first, second] = [seat(ada.id), seat(basil.id, 'llm', 1)];
    const chat = await chatOf([first, second], { chatType: 'autonomous' });
    /** A turn as the job child runs it: reads of the database, writes for the parent, which makes them outside any turn. */
    const turn = async (participantId: string) => {
      const writes = await runWithJobScope(crypto.randomUUID(), async () => {
        await new Response(await handleSendMessage(getChildRepositoriesProxy() as never, chat.id, SINGLE_USER_ID, {
          continueMode: true, respondingParticipantId: participantId, singleTurn: true, neverPauseForUser: true,
        } as never)).text();
        return flushPendingWrites();
      });
      const lines = writes.filter((write) => write.method === 'chats.addMessage').map((write) => write.args[1] as MessageEvent);
      for (const line of lines) await repos().chats.addMessage(chat.id, line);
      return lines.filter((line) => !line.systemSender);
    };
    answers = [reads('Knowledge/keys.md', ''), { text: 'I have read it.' }];
    const read = await turn(first.id);
    expect(read.map((line) => [line.role, line.drewOnClosedFile])).toEqual([['ASSISTANT', true], ['TOOL', true]]);
    answers = [{ text: 'Have you?' }];
    expect((await turn(second.id)).map((line) => line.drewOnClosedFile ?? null)).toEqual([null]);
    expect(await marksOf(chat.id)).toMatchObject({ 'I have read it.': true, 'Have you?': false });
  });
});

describe('an excerpt that Quilltap puts into the prompt by itself', () => {
  const entry = (more: string) => `---\nid: ${crypto.randomUUID()}\nname: Gable Lantern\n${more}---\n\nThe lantern hides a brass key.\n`;
  const lore = async (more: string) => {
    await writeDatabaseDocument(ada.characterDocumentMountPointId!, 'Atlas/Gable Lantern.md', entry(more));
    const chat = await chatOf([seat(ada.id)]);
    answers = [{ text: 'A fine lamp.' }];
    await send(chat.id, { content: 'Tell me of the Gable Lantern.' });
    const told = (await linesOf(chat.id)).filter((m) => m.systemSender === 'commonplaceBook').map((m) => m.content).join('\n');
    return { marks: await marksOf(chat.id), told };
  };

  it('a named Atlas entry whose file is closed marks the turn, and one whose file is open does not', async () => {
    const closed = await lore('embed: false\n');
    expect(closed.told).toContain('hides a brass key');
    expect(closed.marks).toEqual({ 'Tell me of the Gable Lantern.': false, 'A fine lamp.': true });
    const open = await lore('');
    expect(open.told).toContain('hides a brass key');
    expect(open.marks).toMatchObject({ 'A fine lamp.': false });
  });

  it('one that is always on is given whole every turn, and does not', async () => {
    const always = await lore('embed: false\nalwaysOn: true\n');
    expect(always.told).toContain('hides a brass key');
    expect(always.marks).toMatchObject({ 'A fine lamp.': false });
  });
});

describe('a reference answer', () => {
  it('that Carina gives after reading a closed file is marked, with the reply that follows, and no memory is made of it', async () => {
    const chat = await chatOf([seat(ada.id)]);
    await repos().characters.update(basil.id, { canBeCarina: true } as never);
    answers = [reads('Knowledge/keys.md', ''), { text: 'Look under the stair.' }, { text: 'You heard him.' }];
    await send(chat.id, { content: '@Basil: where is the key?' });
    const lines = await linesOf(chat.id);
    const answer = lines.find((m) => m.systemSender === 'carina')!;
    expect(answer).toMatchObject({ content: 'Look under the stair.', drewOnClosedFile: true });
    expect(await marksOf(chat.id)).toMatchObject({ '@Basil: where is the key?': false, 'You heard him.': true });
  });
});

describe('a console', () => {
  it('marks an answer that read a closed file, and not the next one', async () => {
    const chat = await repos().chats.create({ title: 'Console', participants: [], tags: [], contextSummary: null, chatType: 'brahma', consoleConnectionProfileId: profileId } as never);
    const ask = async (content: string) => new Response(await handleBrahmaConsoleMessage(repos() as never, chat.id, SINGLE_USER_ID, { content } as never)).text();
    answers = [
      { text: '', calls: [{ name: 'doc_read_file', arguments: { mount_point: ada.characterDocumentMountPointId!, path: 'Knowledge/keys.md' } }] },
      { text: 'Under a stair.' },
    ];
    await ask('Where is it?');
    answers = [{ text: 'Nothing more.' }];
    await ask('Anything else?');
    expect(await marksOf(chat.id)).toMatchObject({ 'Where is it?': false, 'Under a stair.': true, 'tool doc_read_file': true, 'Nothing more.': false });
  });
});

describe('what is made of a marked line', () => {
  const marked = async () => {
    const chat = await chatOf([seat(ada.id)]);
    answers = [reads('Knowledge/keys.md', ''), { text: SECRET }];
    await send(chat.id, { content: 'Where is the key?' });
    return chat;
  };

  it('its words stay in the stored chunk and are not in the text that is embedded', async () => {
    const chat = await marked();
    await handleConversationRender({ id: crypto.randomUUID(), payload: { chatId: chat.id } } as never);
    const chunks = await repos().conversationChunks.findByChatId(chat.id);
    expect(chunks.map((c) => c.content).join('\n')).toContain('third stair');
    for (const chunk of chunks) {
      const { text, leftOut } = await conversationChunkEmbeddingText(chunk);
      expect(text).not.toContain('third stair');
      expect(leftOut).toBe(true);
    }
  });

  it('an export and an import, a restore and a continued chat carry it; a file without it brings none', async () => {
    const chat = await marked();
    expect(getRawDatabase()!.prepare('SELECT drewOnClosedFile FROM chat_messages WHERE chatId = ? AND content IS NOT NULL ORDER BY createdAt').pluck().all(chat.id)).toContain(1);

    const file = await assembleExportFromStream((async function* () {
      const selection = { type: 'chats', scope: 'selected', selectedIds: [chat.id], includeMemories: false } as never;
      for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
    })() as never);
    const bringIn = async (from: unknown) => {
      const known = new Set((await repos().chats.findAll()).map((c) => c.id));
      await executeImport(SINGLE_USER_ID, from as never, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);
      return (await repos().chats.findAll()).find((c) => !known.has(c.id))!.id;
    };
    expect(await marksOf(await bringIn(file))).toMatchObject({ 'Where is the key?': false, [SECRET]: true });
    const older = JSON.parse(JSON.stringify(file), (key, value) => (key === 'drewOnClosedFile' ? undefined : value));
    expect(Object.values(await marksOf(await bringIn(older)))).not.toContain(true);

    const copy = await chatOf([seat(ada.id)]);
    await applyChatContinuation({ newChatId: copy.id, sourceChatId: chat.id, sourceLedger: EMPTY_DISGUISE_LEDGER, userId: SINGLE_USER_ID, repos: repos() });
    expect(await marksOf(copy.id)).toMatchObject({ 'Where is the key?': false, [SECRET]: true });

    const { zipPath } = await createBackup(SINGLE_USER_ID);
    const before = await repos().chats.findAll();
    const secretMarks = async (chats: ReadonlyArray<{ id: string }>) =>
      (await Promise.all(chats.map((c) => marksOf(c.id)))).filter((m) => SECRET in m).map((m) => m[SECRET]).sort();
    await restore(zipPath, { mode: 'new-account' });
    await fs.rm(zipPath, { force: true });
    const known = new Set(before.map((c) => c.id));
    const restored = await secretMarks((await repos().chats.findAll()).filter((c) => !known.has(c.id)));
    // One of them is the import of the older file, which has no mark.
    expect(restored.filter((marked) => !marked)).toHaveLength(1);
    expect(restored).toEqual(await secretMarks(before));
  }, 120_000);
});
