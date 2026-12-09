/**
 * @jest-environment node
 *
 * The acceptance walkthroughs (spec 4.17 CLI surface, §7): each task that
 * took raw SQL, a guessed store name or coloured prose before 4.17 is done
 * with the calls the table names, through the binary with --data-dir against
 * an instance on the real driver (__tests__/helpers/cli-chats-fixture.js,
 * whose search index comes from the server's `ensureChatMessageFtsSchema`).
 * One case per row of the table.
 */

const { spawnSync } = require('child_process');

const { BIN } = require('../../../helpers/cli-fixture-instance');
const { buildChatsFixture, IDS } = require('../../../helpers/cli-chats-fixture');

let fixture;

beforeAll(() => {
  fixture = buildChatsFixture();
});
afterAll(() => fixture.cleanup());

/** One call: the binary with --data-dir; `calls` counts them per task. */
let calls = 0;
function run(argv) {
  calls++;
  return spawnSync(process.execPath, [BIN, ...argv, '-d', fixture.root], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
  });
}

function json(argv) {
  const r = run([...argv, '--json']);
  expect({ status: r.status, stderr: r.status === 0 ? '' : r.stderr }).toEqual({ status: 0, stderr: '' });
  const env = JSON.parse(r.stdout);
  expect(env.ok).toBe(true);
  return env;
}

beforeEach(() => {
  calls = 0;
});

describe('acceptance walkthroughs', () => {
  it('find the chat where a phrase was said, then show its last 20 messages (2 calls)', () => {
    const hits = json(['chats', 'grep', 'chronometer', '--by-chat']);
    expect(hits.data).toEqual([expect.objectContaining({ chat: { id: IDS.watch, title: 'Lighthouse Watch' }, hits: 2 })]);
    const shown = json(['chats', 'show', hits.data[0].chat.id]);
    expect(shown.page.limit).toBe(20);
    expect(shown.data.messages.map((m) => m.kind)).toEqual(['message', 'message', 'message']);
    expect(shown.data.messages.some((m) => /chronometer/.test(m.content))).toBe(true);
    expect(calls).toBe(2);
  });

  it("show a character's vault files and read one (3 calls)", () => {
    const store = run(['characters', 'show', 'Tobias', '--vault']).stdout.trim();
    expect(store).toBe('Tobias Nettlefold Character Vault');
    const files = json(['stores', 'ls', store]);
    expect(JSON.stringify(files.data)).toContain('properties.json');
    const read = run(['stores', 'read', store, 'properties.json']);
    expect(read.status).toBe(0);
    expect(JSON.parse(read.stdout).aliases).toEqual(['Toby', 'the Keeper']);
    expect(calls).toBe(3);
  });

  it('why did the last background job fail? (1 call)', () => {
    const env = json(['jobs', 'ls', '--status', 'DEAD,FAILED', '--limit', '1']);
    expect(env.data).toEqual([expect.objectContaining({ id: IDS.jobDead, status: 'DEAD', lastError: 'The provider refused the request.' })]);
    expect(env.page.more).toBe(true);
    expect(calls).toBe(1);
  });

  it('what settings does this instance have? (1 call)', () => {
    const env = json(['settings', 'get']);
    const sources = new Set(env.data.map((e) => e.source));
    expect(sources).toEqual(new Set(['instance_settings', 'chat_settings']));
    expect(env.data.find((e) => e.key === 'dataRetention').value).toEqual({ staleChatDays: 45 });
    expect(calls).toBe(1);
  });

  it('which connection profile does a chat use? (1 call)', () => {
    const env = json(['chats', 'show', 'Lighthouse Watch', '--limit', '0']);
    expect(env.data.messages).toEqual([]);
    expect(env.data.chat.participants.map((p) => p.connectionProfile)).toEqual([{ id: IDS.profile, name: 'Brass Engine' }, null]);
    expect(calls).toBe(1);
  });

  it("show today's errors from the log (1 call)", () => {
    const env = json(['logs', '--level', 'error', '--since', 'today']);
    expect(env.data.map((l) => [l.level, l.message])).toEqual([['error', 'Today the provider refused']]);
    expect(calls).toBe(1);
  });

  it("a table's schema and its database (1 call)", () => {
    const env = json(['db', 'schema', 'background_jobs']);
    expect(env.command).toBe('db schema');
    expect(JSON.stringify(env.data)).toContain('lastError');
    expect(calls).toBe(1);
  });

  it('is a server running for this instance? (1 call)', () => {
    const env = json(['status']);
    expect(env.data.lock.state).toBe('absent');
    expect(env.data.server).toBeNull();
    expect(calls).toBe(1);
  });
});
