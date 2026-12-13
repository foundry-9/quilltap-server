/**
 * @jest-environment node
 *
 * The CLI's read verbs (spec 4.17 CLI surface, §5.8, §7 Phase 6): `chats ls |
 * show | grep | export`, `characters ls | show`, `settings get`, `jobs ls |
 * show`, `profiles ls`, `logs --level/--since/--until` over the rolled files,
 * and the follow-ups that are catalogued but refuse. Each runs the binary with
 * --data-dir against an instance built on the real driver, whose message
 * search index comes from the server's `ensureChatMessageFtsSchema`
 * (__tests__/helpers/cli-chats-fixture.js).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { BIN } = require('../../../helpers/cli-fixture-instance');
const { buildChatsFixture, IDS, LONG_LINE } = require('../../../helpers/cli-chats-fixture');

let fixture;
const NOW = new Date();

beforeAll(() => {
  fixture = buildChatsFixture({ now: NOW });
});
afterAll(() => fixture.cleanup());

function run(argv, { env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, ...argv, '-d', fixture.root], {
    encoding: 'utf8',
    cwd: fixture.root,
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1', ...env },
  });
}

/** The envelope of a --json run, with the exit status. */
function json(argv, opts) {
  const r = run([...argv, '--json'], opts);
  let env;
  try {
    env = JSON.parse(r.stdout);
  } catch {
    throw new Error(`not one JSON document (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
  return { ...env, status: r.status, stderr: r.stderr };
}

const codes = (env) => env.warnings.map((w) => w.code);

describe('chats ls', () => {
  it('lists chats by their newest message, with their present participants and project', () => {
    const env = json(['chats', 'ls']);
    expect(env.status).toBe(0);
    expect(env.data.map((c) => c.title)).toEqual(['Lighthouse Watch', 'Harbor Market']);
    expect(env.data[0]).toEqual({
      id: IDS.watch,
      title: 'Lighthouse Watch',
      chatType: 'salon',
      messageCount: 7,
      lastMessageAt: '2026-11-20T12:00:00.000Z',
      project: { id: IDS.project, name: 'Clockwork Garden' },
      // The removed seat is not listed.
      participants: [{ name: 'Tobias Nettlefold', controlledBy: 'llm' }, { name: 'Émeraude Vashti', controlledBy: 'user' }],
    });
    expect(env.page).toEqual({ limit: 50, offset: 0, returned: 2, total: 2, more: false, next: null });
  });

  it('filters by character (any case, accents too: #561), project, type, time and title', () => {
    expect(json(['chats', 'ls', '--character', 'ÉMERAUDE']).data.map((c) => c.id)).toEqual([IDS.watch]);
    expect(json(['chats', 'ls', '--character', 'toby']).data.map((c) => c.id)).toEqual([IDS.watch, IDS.market]);
    expect(json(['chats', 'ls', '--project', 'clockwork']).data.map((c) => c.id)).toEqual([IDS.watch]);
    expect(json(['chats', 'ls', '--type', 'brahma']).data.map((c) => c.id)).toEqual([IDS.market]);
    expect(json(['chats', 'ls', '--since', '2026-11-10']).data.map((c) => c.id)).toEqual([IDS.watch]);
    expect(json(['chats', 'ls', 'HARBOR']).data.map((c) => c.id)).toEqual([IDS.market]);
  });

  it('pages: --limit 1 says there is more and where it starts', () => {
    const env = json(['chats', 'ls', '--limit', '1']);
    expect(env.data).toHaveLength(1);
    expect(env.page).toEqual({ limit: 1, offset: 0, returned: 1, total: 2, more: true, next: { offset: 1 } });
  });

  it('"db chats --character" is the old spelling: it runs chats ls after a notice', () => {
    const env = json(['db', 'chats', '--character', 'Émeraude']);
    expect(env.command).toBe('chats ls');
    expect(env.data.map((c) => c.id)).toEqual([IDS.watch]);
    expect(codes(env)).toEqual(['DEPRECATED_ALIAS']);
    const text = run(['db', 'chats', '--project', 'Clockwork Garden']);
    expect(text.status).toBe(0);
    expect(text.stderr).toContain('"quilltap db chats" is now "quilltap chats ls"');
  });

  it('an unknown character is exit 3', () => {
    const env = json(['chats', 'ls', '--character', 'Nobody']);
    expect([env.status, env.error.code]).toEqual([3, 'NOT_FOUND']);
  });
});

describe('chats show', () => {
  it('the card, and by default what the characters and the user said, oldest first', () => {
    const env = json(['chats', 'show', 'lighthouse']);
    expect(env.status).toBe(0);
    expect(env.data.chat).toEqual({
      id: IDS.watch,
      title: 'Lighthouse Watch',
      chatType: 'salon',
      participants: [
        { name: 'Tobias Nettlefold', controlledBy: 'llm', connectionProfile: { id: IDS.profile, name: 'Brass Engine' } },
        { name: 'Émeraude Vashti', controlledBy: 'user', connectionProfile: null },
      ],
    });
    expect(env.data.messages.map((m) => [m.id, m.speaker, m.kind])).toEqual([
      [IDS.m(1), 'Émeraude Vashti', 'message'],
      [IDS.m(2), 'Tobias Nettlefold', 'message'],
      [IDS.m(6), 'Tobias Nettlefold', 'message'],
    ]);
    // The compressed message comes back as its text.
    expect(env.data.messages[2].content).toBe(LONG_LINE);
    expect(env.page).toEqual({ limit: 20, offset: 0, returned: 3, total: 3, more: false, next: null });
  });

  it('--staff adds the Staff and the announcements; --all-rows adds every row', () => {
    const staff = json(['chats', 'show', IDS.watch, '--staff']).data.messages;
    expect(staff.map((m) => [m.speaker, m.kind])).toEqual([
      ['Émeraude Vashti', 'message'],
      ['Tobias Nettlefold', 'message'],
      ['The Host', 'staff'],
      ['Tobias Nettlefold', 'message'],
      ['Town Crier', 'staff'],
    ]);
    const all = json(['chats', 'show', IDS.watch, '--all-rows']).data.messages;
    expect(all.map((m) => m.kind)).toEqual(['message', 'message', 'staff', 'tool', 'event', 'message', 'staff']);
    expect(all[3]).toEqual(expect.objectContaining({ role: 'TOOL', speaker: null }));
  });

  it('--limit pages back from the newest; --limit 0 is the card alone', () => {
    const one = json(['chats', 'show', IDS.watch, '--limit', '1', '--offset', '1']);
    expect(one.data.messages.map((m) => m.id)).toEqual([IDS.m(2)]);
    expect(one.page).toEqual({ limit: 1, offset: 1, returned: 1, total: 3, more: true, next: { offset: 2 } });
    const card = json(['chats', 'show', IDS.watch, '--limit', '0']);
    expect(card.data.messages).toEqual([]);
    expect(card.data.chat.participants).toHaveLength(2);
    expect(card.page.total).toBe(3);
    // --last is the old spelling of --limit.
    expect(json(['chats', 'show', IDS.watch, '--last', '1']).data.messages.map((m) => m.id)).toEqual([IDS.m(6)]);
  });

  it('a user line with no seat is spoken by "user"', () => {
    const msgs = json(['chats', 'show', 'Harbor']).data.messages;
    expect(msgs.map((m) => m.speaker)).toEqual(['Tobias Nettlefold', 'user', 'Tobias Nettlefold']);
  });

  it('--staff with --all-rows is a usage error', () => {
    const env = json(['chats', 'show', IDS.watch, '--staff', '--all-rows']);
    expect([env.status, env.error.code]).toEqual([2, 'FLAG_CONFLICT']);
  });
});

describe('swipe variants (#584)', () => {
  it('show, grep and export read the variant the Salon shows; --all-swipes reads every one', () => {
    const shown = json(['chats', 'show', IDS.market]);
    expect(shown.data.messages.map((m) => m.id)).toEqual([IDS.m(8), IDS.m(9), IDS.m(11)]);
    expect(shown.page.total).toBe(3);
    const every = json(['chats', 'show', IDS.market, '--all-swipes']);
    expect(every.data.messages.map((m) => m.id)).toEqual([IDS.m(8), IDS.m(9), IDS.m(10), IDS.m(11)]);

    expect(json(['chats', 'grep', 'ferry lantern']).data.map((h) => h.message.id)).toEqual([IDS.m(11)]);
    expect(json(['chats', 'grep', 'ferry lantern', '--all-swipes']).data.map((h) => h.message.id)).toEqual([IDS.m(11), IDS.m(10)]);
    expect(json(['chats', 'grep', 'ferry lantern', '--all-rows']).data.map((h) => h.message.id)).toEqual([IDS.m(11)]);

    const md = run(['chats', 'export', IDS.market]).stdout;
    expect(md).toContain('swings green');
    expect(md).not.toContain('swings red');
    expect(run(['chats', 'export', IDS.market, '--all-swipes']).stdout).toContain('swings red');
  });
});

describe('chats grep', () => {
  it('asks the search index: what was said, whole words, newest first, no scan', () => {
    const env = json(['chats', 'grep', 'chronometer']);
    expect(env.status).toBe(0);
    expect(codes(env)).toEqual([]);
    expect(env.data.map((h) => h.message.id)).toEqual([IDS.m(2), IDS.m(1)]);
    expect(env.data[0]).toEqual({
      chat: { id: IDS.watch, title: 'Lighthouse Watch' },
      message: { id: IDS.m(2), createdAt: '2026-11-20T09:00:00.000Z', speaker: 'Tobias Nettlefold', role: 'ASSISTANT', kind: 'message' },
      snippet: 'I wound the brass chronometer twice, as always.',
    });
    expect(env.page).toEqual({ limit: 50, offset: 0, returned: 2, total: 2, more: false, next: null });
  });

  it('matches word prefixes and folds accents, as the Salon\'s search does', () => {
    expect(json(['chats', 'grep', 'walk']).data.map((h) => h.message.id)).toEqual([IDS.m(8)]);
    const cafe = json(['chats', 'grep', 'cafe']);
    // The announcement also says café, but the index holds only what was said.
    expect(cafe.data.map((h) => h.message.id)).toEqual([IDS.m(6)]);
    expect(cafe.data[0].snippet).toContain('café au lait');
  });

  it('--staff and --all-rows scan the text, and say so', () => {
    const staff = json(['chats', 'grep', 'chronometer', '--staff']);
    expect(staff.data.map((h) => h.message.id)).toEqual([IDS.m(3), IDS.m(2), IDS.m(1)]);
    expect(staff.warnings).toEqual([expect.objectContaining({ code: 'SCAN', message: expect.stringContaining('8 messages') })]);
    expect(staff.page.total).toBeNull();
    const all = json(['chats', 'grep', 'chronometer', '--all-rows']);
    expect(all.data.map((h) => h.message.kind)).toEqual(['event', 'tool', 'staff', 'message', 'message']); // same time: by id, newest first
    expect(codes(all)).toEqual(['SCAN']);
  });

  it('a phrase with no word of two letters falls back to the scan, as the server does', () => {
    const env = json(['chats', 'grep', 'a b c']);
    expect(env.data.map((h) => h.message.id)).toEqual([IDS.m(9)]);
    expect(env.data[0].message.speaker).toBe('user');
    expect(codes(env)).toEqual(['SCAN']);
  });

  it('--by-chat gives one row per chat with its hits', () => {
    const env = json(['chats', 'grep', 'chronometer', '--by-chat', '--staff']);
    expect(env.data).toEqual([{ chat: { id: IDS.watch, title: 'Lighthouse Watch' }, hits: 3, lastHitAt: '2026-11-20T10:00:00.000Z' }]);
    expect(env.page.total).toBe(1);
  });

  it('--chat, --character, --project, --since and --until narrow it', () => {
    expect(json(['chats', 'grep', 'the', '--chat', 'Harbor']).data.map((h) => h.message.id)).toEqual([IDS.m(8)]);
    expect(json(['chats', 'grep', 'the', '--project', 'Clockwork Garden']).data.every((h) => h.chat.id === IDS.watch)).toBe(true);
    expect(json(['chats', 'grep', 'chronometer', '--character', 'Émeraude']).data).toHaveLength(2);
    expect(json(['chats', 'grep', 'chronometer', '--since', '2026-11-20T08:30:00Z']).data.map((h) => h.message.id)).toEqual([IDS.m(2)]);
    expect(json(['chats', 'grep', 'chronometer', '--until', '2026-11-20T08:30:00Z']).data.map((h) => h.message.id)).toEqual([IDS.m(1)]);
  });

  it('pages a scan by fetching one row past the limit', () => {
    const env = json(['chats', 'grep', 'chronometer', '--staff', '--limit', '2']);
    expect(env.data).toHaveLength(2);
    expect(env.page).toEqual({ limit: 2, offset: 0, returned: 2, total: null, more: true, next: { offset: 2 } });
  });

  it('prints a table in text mode', () => {
    const r = run(['chats', 'grep', 'chronometer']);
    expect(r.status).toBe(0);
    expect(r.stdout.split('\n')[0]).toMatch(/^createdAt\s+chat\s+speaker\s+snippet$/);
    expect(r.stdout).toContain('Lighthouse Watch');
  });
});

describe('chats export', () => {
  it('prints the whole chat as Markdown by default, never cut', () => {
    const r = run(['chats', 'export', 'Lighthouse']);
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith('# Lighthouse Watch\n')).toBe(true);
    expect(r.stdout).toContain('## Émeraude Vashti — 2026-11-20T08:00:00.000Z');
    expect(r.stdout).toContain(LONG_LINE.trim());
    expect(r.stdout).not.toContain('The Host');
  });

  it('--format txt, and --staff, and --json gives the show object for every message', () => {
    const txt = run(['chats', 'export', 'Lighthouse', '--format', 'txt', '--staff']);
    expect(txt.stdout).toContain('[2026-11-20T10:00:00.000Z] The Host: The chronometer chimes the hour for everyone.');
    const env = json(['chats', 'export', 'Lighthouse']);
    expect(env.data.messages).toHaveLength(3);
    expect(env.page).toBeUndefined();
    expect(env.data.chat.id).toBe(IDS.watch);
  });

  it('--out writes the file and reports it; --read-only refuses --out but not stdout', () => {
    const out = path.join(fixture.root, 'watch.json');
    const env = json(['chats', 'export', 'Lighthouse', '--format', 'json', '--out', out]);
    expect(env.status).toBe(0);
    expect(env.data).toEqual({ out, format: 'json', bytes: fs.statSync(out).size, messages: 3 });
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).messages.map((m) => m.id)).toEqual([IDS.m(1), IDS.m(2), IDS.m(6)]);

    const refused = json(['chats', 'export', 'Lighthouse', '--out', path.join(fixture.root, 'no.md'), '--read-only']);
    expect([refused.status, refused.error.code]).toEqual([2, 'READ_ONLY']);
    expect(fs.existsSync(path.join(fixture.root, 'no.md'))).toBe(false);
    expect(run(['chats', 'export', 'Lighthouse', '--read-only']).status).toBe(0);
  });
});

describe('characters ls and show', () => {
  it('lists by name with vault aliases; archived ones only with --archived', () => {
    const env = json(['characters', 'ls']);
    expect(env.data).toEqual([
      { id: IDS.tobias, name: 'Tobias Nettlefold', aliases: ['Toby', 'the Keeper'], controlledBy: 'llm', archived: false },
      { id: IDS.emeraude, name: 'Émeraude Vashti', aliases: [], controlledBy: 'user', archived: false },
    ]);
    expect(json(['characters', 'ls', '--archived']).data.map((c) => c.name)).toContain('Pell Ashgrove');
    expect(json(['characters', 'ls', 'KEEPER']).data.map((c) => c.id)).toEqual([IDS.tobias]);
    expect(json(['characters', 'ls', 'émer']).data.map((c) => c.id)).toEqual([IDS.emeraude]);
  });

  it('shows one character with its vault, profile, chats and memories', () => {
    const env = json(['characters', 'show', 'toby']);
    expect(env.data).toEqual({
      id: IDS.tobias,
      name: 'Tobias Nettlefold',
      aliases: ['Toby', 'the Keeper'],
      pronouns: { subject: 'he', object: 'him', possessive: 'his' },
      controlledBy: 'llm',
      archived: false,
      defaultConnectionProfile: { id: IDS.profile, name: 'Brass Engine' },
      vault: { storeId: IDS.vault, storeName: 'Tobias Nettlefold Character Vault' },
      chats: { count: 2, lastAt: '2026-11-20T12:00:00.000Z' },
      memories: { count: 1 },
    });
  });

  it('--vault prints only the store name; no vault is exit 3', () => {
    const r = run(['characters', 'show', 'Tobias', '--vault']);
    expect([r.status, r.stdout]).toEqual([0, 'Tobias Nettlefold Character Vault\n']);
    const none = json(['characters', 'show', 'émeraude vashti', '--vault']);
    expect([none.status, none.error.code]).toEqual([3, 'NOT_FOUND']);
  });

  it('a name several characters contain is exit 4 with the candidates', () => {
    const env = json(['characters', 'show', 'e']);
    expect([env.status, env.error.code]).toEqual([4, 'AMBIGUOUS']);
    expect(env.error.candidates.map((c) => c.id).sort()).toEqual([IDS.emeraude, IDS.pell, IDS.tobias].sort());
  });
});

describe('settings get', () => {
  it('reads instance_settings only', () => {
    const env = json(['settings', 'get']);
    expect(env.status).toBe(0);
    const byKey = Object.fromEntries(env.data.map((e) => [e.key, e]));
    expect(byKey.dataRetention).toEqual({ key: 'dataRetention', value: { staleChatDays: 45 }, source: 'instance_settings' });
    expect(byKey.highest_app_version.value).toBe('4.17.0');
    expect(byKey.timezone).toEqual({ key: 'timezone', value: 'Europe/Lisbon', source: 'instance_settings' });
    // Only stored keys are listed; a preference never saved reads as its default on the server.
    expect(byKey.tagStyles).toBeUndefined();
    expect(new Set(env.data.map((e) => e.source))).toEqual(new Set(['instance_settings']));
    expect(codes(env)).toEqual([]);
    expect(env.data.map((e) => e.key)).toEqual([...env.data.map((e) => e.key)].sort());
  });

  it('one key prints its value alone; an unknown key is exit 3', () => {
    const r = run(['settings', 'get', 'dataRetention']);
    expect(JSON.parse(r.stdout)).toEqual({ staleChatDays: 45 });
    expect(r.stderr).toBe('');
    expect(json(['settings', 'get', 'timezone']).data).toEqual({ key: 'timezone', value: 'Europe/Lisbon', source: 'instance_settings' });
    const missing = json(['settings', 'get', 'nothingLikeThis']);
    expect([missing.status, missing.error.code]).toEqual([3, 'NOT_FOUND']);
    // A former chat_settings column (the table is gone since 4.18) is not a setting.
    expect(json(['settings', 'get', 'autoDetectRng']).error.code).toBe('NOT_FOUND');
  });
});

describe('jobs ls and show', () => {
  it('lists everything but COMPLETED by default, newest first', () => {
    const env = json(['jobs', 'ls']);
    expect(env.data.map((j) => j.status)).toEqual(['DEAD', 'FAILED', 'PENDING']);
    expect(env.data[0]).toEqual({
      id: IDS.jobDead, type: 'MEMORY_EXTRACTION', status: 'DEAD', attempts: 3, maxAttempts: 3,
      lastError: 'The provider refused the request.', createdAt: '2026-11-20T13:00:00.000Z', completedAt: null,
    });
  });

  it('--status (any case, comma-separated, or all), --type and --since filter it', () => {
    expect(json(['jobs', 'ls', '--status', 'all']).data).toHaveLength(4);
    expect(json(['jobs', 'ls', '--status', 'completed']).data.map((j) => j.id)).toEqual([IDS.jobDone]);
    expect(json(['jobs', 'ls', '--type', 'memory_extraction']).data.map((j) => j.id)).toEqual([IDS.jobDead, IDS.jobPending]);
    expect(json(['jobs', 'ls', '--status', 'all', '--since', '2026-11-20T12:30:00Z']).data.map((j) => j.id)).toEqual([IDS.jobDone, IDS.jobDead]);
    const bad = json(['jobs', 'ls', '--status', 'LOST']);
    expect([bad.status, bad.error.code]).toEqual([2, 'BAD_VALUE']);
  });

  it('shows one job by id or prefix, payload parsed; a shared prefix is exit 4', () => {
    const env = json(['jobs', 'show', 'dead']);
    expect(env.data).toEqual(expect.objectContaining({ id: IDS.jobDead, status: 'DEAD', payload: { chatId: IDS.watch } }));
    expect(json(['jobs', 'show', IDS.jobFailed]).data.id).toBe(IDS.jobFailed);
    const shared = json(['jobs', 'show', 'fa1']);
    expect([shared.status, shared.error.code]).toEqual([4, 'AMBIGUOUS']);
    const none = json(['jobs', 'show', 'zzz']);
    expect([none.status, none.error.code]).toEqual([3, 'NOT_FOUND']);
  });
});

describe('profiles ls', () => {
  it('lists every kind, says whether a key is named, and never shows one', () => {
    const env = json(['profiles', 'ls']);
    expect(env.data).toEqual([
      { id: IDS.profile, kind: 'chat', name: 'Brass Engine', provider: 'ANTHROPIC', modelName: 'model-a', isDefault: true, hasKey: true },
      { id: IDS.imageProfile, kind: 'image', name: 'Lamplight', provider: 'OPENAI', modelName: 'image-b', isDefault: false, hasKey: false },
      { id: IDS.embeddingProfile, kind: 'embedding', name: 'Index Weaver', provider: 'OLLAMA', modelName: 'embed-c', isDefault: false, hasKey: false },
    ]);
    expect(JSON.stringify(env)).not.toContain('key-1');
    expect(json(['profiles', 'ls', '--kind', 'image']).data.map((p) => p.id)).toEqual([IDS.imageProfile]);
  });
});

describe('logs --level, --since, --until over the rolled files', () => {
  it('--level reads combined.log and its rolled files, oldest first, at that level or above', () => {
    const env = json(['logs', '--level', 'error']);
    expect(env.data.map((l) => l.message)).toEqual(['A week-old failure', 'Yesterday the index stalled', 'Today the provider refused']);
    expect(json(['logs', '--level', 'warn']).data.map((l) => l.level)).toEqual(['error', 'error', 'error', 'warn']);
  });

  it('--since and --until keep the entries in the window; a rolled file older than --since is not read', () => {
    const since = new Date(NOW.getTime() - 31 * 3_600_000).toISOString();
    const until = new Date(NOW.getTime() - 28 * 3_600_000).toISOString();
    expect(json(['logs', '--since', since, '--until', until]).data.map((l) => l.message))
      .toEqual(['Yesterday the index stalled', 'Yesterday detail']);
    expect(json(['logs', '--level', 'error', '--since', 'today']).data.map((l) => l.message)).toEqual(['Today the provider refused']);
  });

  it('--tail keeps the newest matches; without the new flags only the active file is read', () => {
    expect(json(['logs', '--level', 'error', '--tail', '1']).data.map((l) => l.message)).toEqual(['Today the provider refused']);
    const plain = json(['logs']).data;
    expect(plain.map((l) => l.message || l.raw)).toEqual(['Server ready', 'plain text line', 'Today the provider refused', 'Today a slow request']);
  });

  it('a bad level or time is a usage error', () => {
    expect(json(['logs', '--level', 'loud']).status).toBe(2);
    expect(json(['logs', '--since', 'last tuesday']).status).toBe(2);
  });
});

describe('the follow-ups are catalogued, hidden, and refuse', () => {
  it.each([
    [['settings', 'set', 'timezone', 'Europe/Lisbon']],
    [['jobs', 'retry', IDS.jobDead]],
    [['profiles', 'test', 'Brass Engine']],
  ])('%j exits 2 (NOT_AVAILABLE) and changes nothing', (argv) => {
    const env = json(argv);
    expect([env.status, env.error.code]).toEqual([2, 'NOT_AVAILABLE']);
    expect(env.error.message).toContain('not available yet');
  });

  it('help does not list them', () => {
    expect(run(['settings', '--help']).stdout).not.toMatch(/^\s+set\s/m);
    expect(run(['jobs', '--help']).stdout).not.toMatch(/^\s+retry\s/m);
    expect(run(['profiles', '--help']).stdout).not.toMatch(/^\s+test\s/m);
  });
});
