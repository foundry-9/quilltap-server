/**
 * A SillyTavern import that fails leaves nothing of itself (refactor 5.1,
 * S14.P4, L270). It made its characters and its chat before the lines went in,
 * and a failure left them, so that every retry made them again. What can refuse
 * an import is asked before anything is made, and what was made is removed when
 * a step fails all the same. A real instance; refusals are made with a trigger,
 * so that each fails as SQLite fails it.
 */

// A chat that is imported is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

const mockSettingsFail = jest.fn();
jest.mock('@/lib/memory/settings', () => {
  const real = jest.requireActual<typeof import('@/lib/memory/settings')>('@/lib/memory/settings');
  return { ...real, readExtractionSettings: async () => { mockSettingsFail(); return real.readExtractionSettings(); } };
});

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(120_000);

const LINES = 1500;
const TITLE = 'The Lamp Room';

let instance: RealInstance | undefined;
let profileId: string;
let orla: string;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;

const fileOf = (count: number) => ({
  messages: Array.from({ length: count }, (_, n) => ({
    name: n % 2 ? 'Hesper' : 'Tobiah', is_user: n % 2 === 0, is_name: true, send_date: Date.UTC(2024, 1, 3) + n * 1000, mes: `Line ${n}`,
  })),
});
const TOBIAH = { speakerName: 'Tobiah', isUser: true, mappingType: 'create_character', entityName: 'Tobiah', controlledBy: 'user' };
const HESPER = { speakerName: 'Hesper', isUser: false, mappingType: 'create_character', entityName: 'Hesper', controlledBy: 'llm' };
const asOrla = () => ({ ...HESPER, mappingType: 'existing_character', entityId: orla, entityName: 'Orla' });

const wizard = (mappings: object[] = [TOBIAH, HESPER], more: object = {}) => importMultiCharacterChat(SINGLE_USER_ID, {
  chatData: fileOf(LINES), mappings, defaultConnectionProfileId: profileId, title: TITLE, ...more,
} as never, repos());
const failureOf = (work: Promise<unknown>) => work.then(() => 'imported', (error: Error) => error.message);

/** Everything an import makes, by name. */
const here = () => ({
  chats: main().prepare('SELECT title FROM chats').pluck().all(),
  messages: main().prepare('SELECT COUNT(*) FROM chat_messages').pluck().get(),
  characters: main().prepare('SELECT name FROM characters ORDER BY name').pluck().all(),
  vaults: index().prepare("SELECT COUNT(*) FROM doc_mount_points WHERE storeType = 'character'").pluck().get(),
});
const ONLY_ORLA = { chats: [], messages: 0, characters: ['Orla'], vaults: 1 };

/** Runs `work` while the database refuses each of these changes. */
async function refusing<T>(changes: string[], work: () => Promise<T>): Promise<T> {
  changes.forEach((change, n) => main().exec(
    `CREATE TEMP TRIGGER refuse_${n} BEFORE ${change} BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`,
  ));
  try { return await work(); } finally { changes.forEach((_, n) => main().exec(`DROP TRIGGER refuse_${n}`)); }
}
/** The connection breaks at the third batch: an I/O failure, where a refused row would only be left out. */
function failTheThirdBatch() {
  const db = main();
  const prepare = db.prepare.bind(db);
  let inserts = 0;
  return jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    if (!/^\s*INSERT INTO "?chat_messages"?/i.test(sql) || ++inserts <= ROWS_PER_TRANSCRIPT_BATCH * 2) return statement;
    return { run: () => { throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' }); } };
  }) as never);
}

beforeAll(async () => {
  instance = await startRealInstance('sillytavern-import-failed', { template: true });
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  for (const { id } of await repos().characters.findAllRaw()) await repos().characters.delete(id);
  index().prepare("DELETE FROM doc_mount_points WHERE storeType = 'character'").run();
  orla = (await repos().characters.create({ name: 'Orla', controlledBy: 'llm' } as never)).id;
}, 240_000);
beforeEach(() => { expect(here()).toEqual(ONLY_ORLA); });
afterEach(async () => {
  jest.restoreAllMocks();
  for (const { id } of await repos().chats.findAll()) await repos().chats.delete(id);
  for (const { id } of await repos().characters.findAllRaw()) if (id !== orla) await repos().characters.delete(id);
  index().prepare("DELETE FROM doc_mount_points WHERE storeType = 'character' AND id <> ?")
    .run((await repos().characters.findByIdRaw(orla))!.characterDocumentMountPointId);
});
afterAll(async () => { await instance?.stop(); });

describe('what can refuse an import is asked before anything is made', () => {
  const refused: Array<[string, () => Promise<unknown>, RegExp]> = [
    ['a second speaker whose character is gone', () =>
      wizard([TOBIAH, { ...asOrla(), entityId: crypto.randomUUID() }]), /^Character not found: Orla$/],
    ['a speaker whose connection profile is gone', () =>
      wizard([TOBIAH, { ...HESPER, connectionProfileId: crypto.randomUUID() }]), /Connection profile not found.*Hesper/],
    ['a second new character whom the schema refuses', () =>
      wizard([TOBIAH, { ...HESPER, entityName: 7 }]), /name/i],
    ['a chat that the schema refuses', () => wizard(undefined, { title: 7 }), /title/i],
    ['a line that the schema refuses', () =>
      wizard(undefined, { chatData: { messages: [...fileOf(3).messages, { ...fileOf(4).messages[3], mes: { odd: true } }] } }), /1 of the chat's 4 message/],
  ];
  it.each(refused)('%s', async (_what, run, message) => {
    const makeCharacter = jest.spyOn(repos().characters, 'create');
    const makeChat = jest.spyOn(repos().chats, 'create');
    expect(await failureOf(run())).toMatch(message);
    expect(makeCharacter).not.toHaveBeenCalled();
    expect(makeChat).not.toHaveBeenCalled();
    expect(here()).toEqual(ONLY_ORLA);
  });
});

describe('a read that fails is not "not found"', () => {
  const unread = async (table: string, run: () => Promise<unknown>) => {
    const mend = instance!.breakTable(table);
    const error = await run().then(() => null, (failure: unknown) => failure).finally(mend);
    expect(error).toMatchObject({ code: 'READ_FAILED' });
    expect(here()).toEqual(ONLY_ORLA);
  };
  const oneCharacter = () => importLegacyChat({ chatData: fileOf(2), characterId: orla, connectionProfileId: profileId } as never, repos());

  it('for a mapped connection profile', async () => {
    const { connections } = repos();
    const read = connections.findById.bind(connections);
    let mend: (() => void) | undefined;
    // The default profile is read first, and can be.
    jest.spyOn(connections, 'findById').mockImplementation(async (id) => {
      if (id !== profileId) mend = instance!.breakTable('connection_profiles');
      return read(id);
    });
    const error = await wizard([TOBIAH, { ...HESPER, connectionProfileId: crypto.randomUUID() }])
      .then(() => null, (failure: unknown) => failure).finally(() => mend?.());
    expect(error).toMatchObject({ code: 'READ_FAILED' });
    expect(here()).toEqual(ONLY_ORLA);
  });
  it('for the default connection profile', () => unread('connection_profiles', () => wizard()));
  it('for a mapped character', () => unread('characters', () => wizard([TOBIAH, asOrla()])));
  it('for the character of a one-character import', () => unread('characters', oneCharacter));
  it('for the profile of a one-character import', () => unread('connection_profiles', oneCharacter));
});

describe('an import that fails on the way', () => {
  it('leaves no character and no store, however often, when a new vault cannot be written', async () => {
    const stores = () => index().prepare('SELECT name FROM doc_mount_points ORDER BY name').pluck().all();
    const before = stores();
    const hespers = `(SELECT id FROM doc_mount_points WHERE name LIKE 'Hesper%')`;
    index().exec(`CREATE TEMP TRIGGER no_room BEFORE INSERT ON doc_mount_file_links WHEN NEW.mountPointId IN ${hespers} BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`);
    try {
      for (let time = 0; time < 2; time++) {
        expect(await failureOf(wizard())).toMatch(/disk is full$/);
        expect(stores()).toEqual(before);
        expect(here()).toEqual(ONLY_ORLA);
      }
      // One that cannot be removed either is named, once.
      index().exec("CREATE TEMP TRIGGER keep_store BEFORE DELETE ON doc_mount_points WHEN OLD.name LIKE 'Hesper%' BEGIN SELECT RAISE(FAIL, 'refused'); END");
      const message = await failureOf(wizard()).finally(() => index().exec('DROP TRIGGER keep_store'));
      expect(message.match(/the document store "Hesper Character Vault"/g)).toHaveLength(1);
      expect(here()).toEqual({ ...ONLY_ORLA, vaults: 2 });
    } finally { index().exec('DROP TRIGGER no_room'); }
  });

  it('does not name a character whose row went at the second try', async () => {
    index().exec("CREATE TEMP TRIGGER no_room BEFORE INSERT ON doc_mount_file_links BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
    const rows = repos().characters as unknown as { _delete(id: string): Promise<boolean> };
    const real = rows._delete.bind(rows);
    const remove = jest.spyOn(rows, '_delete').mockImplementationOnce((id) => refusing(['DELETE ON main.characters'], () => real(id)));
    const message = await failureOf(wizard()).finally(() => index().exec('DROP TRIGGER no_room'));
    expect(remove).toHaveBeenCalled();
    expect(message).toMatch(/disk is full$/);
    expect(here()).toEqual(ONLY_ORLA);
  });

  it('leaves no chat, no line and no new character, and a retry makes one of each', async () => {
    const broken = failTheThirdBatch();
    expect(await failureOf(wizard())).toBe('disk I/O error');
    broken.mockRestore();
    expect(here()).toEqual(ONLY_ORLA);

    await wizard();
    expect(here()).toEqual({ chats: [TITLE], messages: LINES, characters: ['Hesper', 'Orla', 'Tobiah'], vaults: 3 });
  });

  it('keeps a character that was here before and was only mapped', async () => {
    const broken = failTheThirdBatch();
    expect(await failureOf(wizard([TOBIAH, asOrla()]))).toBe('disk I/O error');
    broken.mockRestore();
    expect(here()).toEqual(ONLY_ORLA);
    expect((await repos().characters.findById(orla))!.name).toBe('Orla');
  });

  it('leaves no chat when it was for one character', async () => {
    const broken = failTheThirdBatch();
    expect(await failureOf(importLegacyChat(
      { chatData: fileOf(LINES), characterId: orla, connectionProfileId: profileId } as never, repos(),
    ))).toBe('disk I/O error');
    broken.mockRestore();
    expect(here()).toEqual(ONLY_ORLA);
  });

  it('removes the characters when the chat cannot be made', async () => {
    expect(await refusing(['INSERT ON main.chats'], () => failureOf(wizard()))).toMatch(/disk is full/);
    expect(here()).toEqual(ONLY_ORLA);
  });

  it('removes the first character when the second cannot be made', async () => {
    expect(await refusing(["INSERT ON main.characters WHEN NEW.name = 'Hesper'"], () => failureOf(wizard()))).toMatch(/disk is full/);
    expect(here()).toEqual(ONLY_ORLA);
  });

  it('removes the characters when somebody deletes the chat meanwhile', async () => {
    const { chats } = repos();
    const insert = chats.insertTranscript.bind(chats);
    jest.spyOn(chats, 'insertTranscript').mockImplementation(async (chatId, ...rest) => {
      await chats.delete(chatId);
      return insert(chatId, ...rest);
    });
    expect(await failureOf(wizard())).toMatch(/^The chat was not imported: it was deleted while/);
    expect(here()).toEqual(ONLY_ORLA);
  });
});

describe('what cannot be removed is named', () => {
  const failing = (changes: string[]) => {
    const broken = failTheThirdBatch();
    return refusing(changes, () => failureOf(wizard())).finally(() => broken.mockRestore());
  };

  it('a new character, and the rest goes', async () => {
    const message = await failing(["DELETE ON main.characters WHEN OLD.name = 'Hesper'"]);
    expect(message).toMatch(/^disk I\/O error/);
    expect(message).toContain('the character "Hesper"');
    expect(message).not.toMatch(/Tobiah|Lamp Room/);
    expect(here()).toEqual({ ...ONLY_ORLA, characters: ['Hesper', 'Orla'], vaults: 2 });
  });

  it('the document store of a new character', async () => {
    index().exec("CREATE TEMP TRIGGER keep_store BEFORE DELETE ON doc_mount_points WHEN OLD.name LIKE 'Hesper%' BEGIN SELECT RAISE(FAIL, 'refused'); END");
    const message = await failing([]).finally(() => index().exec('DROP TRIGGER keep_store'));
    expect(message).toContain('the document store of "Hesper"');
    expect(message).not.toMatch(/the character|Tobiah/);
    expect(here()).toEqual({ ...ONLY_ORLA, vaults: 2 });
  });

  it('the chat, which then keeps the characters that sit in it', async () => {
    const message = await failing(['DELETE ON main.chats']);
    expect(message).toContain(`the chat "${TITLE}"`);
    expect(message).toContain('the character "Tobiah"');
    expect(message).toContain('the character "Hesper"');
    expect(here()).toMatchObject({ chats: [TITLE], characters: ['Hesper', 'Orla', 'Tobiah'], vaults: 3 });
  });

  it.each([
    ['a file was put into its vault', 'Notes/lamp-oil.md'],
    ['a file of its vault was changed', 'description.md'],
  ])('a new character, which is kept with its vault, when %s meanwhile', async (_what, path) => {
    const { chats, characters } = repos();
    const insert = chats.insertTranscript.bind(chats);
    let vault = '';
    jest.spyOn(chats, 'insertTranscript').mockImplementation(async (...args) => {
      vault = (await characters.findAllRaw()).find(({ name }) => name === 'Hesper')!.characterDocumentMountPointId!;
      await writeDatabaseDocument(vault, path, 'Two barrels are left.');
      return insert(...args);
    });
    const broken = failTheThirdBatch();
    const message = await failureOf(wizard());
    broken.mockRestore();
    expect(message).toContain('the character "Hesper"');
    expect(message).not.toMatch(/Tobiah|Lamp Room/);
    expect(here()).toEqual({ ...ONLY_ORLA, characters: ['Hesper', 'Orla'], vaults: 2 });
    expect(index().prepare('SELECT COUNT(*) FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?').pluck().get(vault, path)).toBe(1);
  });

  it('a new character that was given a place in another chat meanwhile', async () => {
    const { chats } = repos();
    const insert = chats.insertTranscript.bind(chats);
    jest.spyOn(chats, 'insertTranscript').mockImplementation(async (chatId, ...rest) => {
      const { participants } = (await chats.findById(chatId))!;
      await chats.create({ title: 'The Pier', participants: [{ ...participants[1], id: crypto.randomUUID() }] } as never);
      return insert(chatId, ...rest);
    });
    const broken = failTheThirdBatch();
    const message = await failureOf(wizard());
    broken.mockRestore();
    expect(message).toContain('the character "Hesper"');
    expect(message).not.toContain('Tobiah');
    expect(here()).toMatchObject({ chats: ['The Pier'], messages: 0, characters: ['Hesper', 'Orla'] });
  });
});

describe('an import that is saved', () => {
  it('is answered as saved when its memories cannot be queued', async () => {
    const answer = await refusing(['INSERT ON main.background_jobs'], () =>
      wizard(undefined, { chatData: fileOf(4), createMemories: true }));
    expect(answer.chat._count.messages).toBe(4);
    expect(answer.memoryJobCount).toBeUndefined();
    expect(answer.warning).toMatch(/memory analysis could not be queued.*Analyze for Memories/);
    expect(here()).toMatchObject({ chats: [TITLE], messages: 4, characters: ['Hesper', 'Orla', 'Tobiah'] });
  });

  it('is answered as saved when the settings of memory extraction fail in any way', async () => {
    mockSettingsFail.mockImplementationOnce(() => { throw new TypeError('odd'); });
    const answer = await wizard(undefined, { chatData: fileOf(4), createMemories: true });
    expect(answer.memoryJobCount).toBeUndefined();
    expect(answer.warning).toMatch(/could not be queued/);
  });

  it('has no warning when nothing failed', async () => {
    const answer = await wizard(undefined, { chatData: fileOf(4), createMemories: true });
    expect(answer.memoryJobCount).toBeGreaterThan(0);
    expect(answer.warning).toBeUndefined();
  });

  it('may have no line at all', async () => {
    await wizard(undefined, { chatData: { messages: [] } });
    expect(here()).toMatchObject({ chats: [TITLE], messages: 0, characters: ['Hesper', 'Orla', 'Tobiah'] });
  });
});
