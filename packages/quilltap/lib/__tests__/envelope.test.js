/**
 * The --json envelope and the output module (spec 4.17 CLI surface, §5.4):
 * its shape, the streams, `page`, truncation in lists, BLOBs, the compact
 * table, and the DEFAULT_INSTANCE warning.
 *
 * @jest-environment node
 */

'use strict';

const output = require('../cli/output');
const { CliError } = require('../cli/errors');
const { runLine } = require('./helpers/invoke');

afterEach(() => {
  output.resetCurrent();
  jest.restoreAllMocks();
});

describe('the success envelope', () => {
  it('is { ok, command, instance, data, warnings } for a single record, with no page', () => {
    const env = output.successEnvelope({
      command: 'instances show',
      instance: { instanceName: 'Sandbox', source: 'instance-flag', root: '/x' },
      value: { name: 'Sandbox' },
    });
    expect(env).toEqual({
      ok: true,
      command: 'instances show',
      instance: { name: 'Sandbox', source: 'instance-flag' },
      data: { name: 'Sandbox' },
      warnings: [],
    });
  });

  it('carries page for a list', () => {
    const page = output.makePage({ limit: 50, offset: 0, returned: 1, total: 1 });
    const env = output.successEnvelope({ command: 'db chats', instance: null, value: output.result([{ id: 'a' }], { page }) });
    expect(env.page).toEqual({ limit: 50, offset: 0, returned: 1, total: 1, more: false, next: null });
    expect(Object.keys(env)).toEqual(['ok', 'command', 'instance', 'data', 'page', 'warnings']);
  });

  it('a command that addresses no instance has instance null', () => {
    expect(output.successEnvelope({ command: 'commands', instance: null, value: {} }).instance).toBeNull();
  });
});

describe('page', () => {
  it('says where the next page starts when more rows exist', () => {
    expect(output.makePage({ limit: 50, offset: 0, returned: 50, total: 120 }))
      .toEqual({ limit: 50, offset: 0, returned: 50, total: 120, more: true, next: { offset: 50 } });
  });

  it('takes more from the caller when the total is not counted', () => {
    expect(output.makePage({ limit: 2, offset: 4, returned: 2, total: null, more: true }))
      .toEqual({ limit: 2, offset: 4, returned: 2, total: null, more: true, next: { offset: 6 } });
  });

  it('listBounds: default 50, --limit, --offset, --all, and --all with --limit refused', () => {
    expect(output.listBounds({})).toEqual({ limit: 50, offset: 0 });
    expect(output.listBounds({ limit: '5', offset: '10' })).toEqual({ limit: 5, offset: 10 });
    expect(output.listBounds({ all: true })).toEqual({ limit: null, offset: 0 });
    expect(() => output.listBounds({ all: true, limit: '5' })).toThrow(expect.objectContaining({ code: 'FLAG_CONFLICT', exitCode: 2 }));
  });

  it('pageOf: --limit 0 returns no rows and still counts them', () => {
    const { rows, page } = output.pageOf([1, 2, 3], { limit: 0, offset: 0 });
    expect(rows).toEqual([]);
    expect(page.total).toBe(3);
    expect(page.returned).toBe(0);
    // A count only: no next page to follow, so a script that walks `next` stops.
    expect(page.more).toBe(false);
    expect(page.next).toBeNull();
  });
});

describe('truncation', () => {
  const long = 'x'.repeat(2500);

  it('cuts strings over 2,000 characters in a list and warns once with the count', () => {
    const page = output.makePage({ limit: 50, offset: 0, returned: 2, total: 2 });
    const env = output.successEnvelope({
      command: 'memories ls',
      instance: null,
      value: output.result([{ content: long }, { content: long, nested: { more: long } }], { page }),
    });
    expect(env.data[0].content).toBe(`${'x'.repeat(2000)}… [+500 chars]`);
    expect(env.data[1].nested.more).toHaveLength(2000 + '… [+500 chars]'.length);
    expect(env.warnings).toEqual([{ code: 'TRUNCATED_TEXT', message: expect.stringMatching(/^3 text fields were cut at 2000/) }]);
  });

  it('never cuts a single record', () => {
    const env = output.successEnvelope({ command: 'db message', instance: null, value: { content: long } });
    expect(env.data.content).toBe(long);
    expect(env.warnings).toEqual([]);
  });

  it('--full lifts the cut', () => {
    const page = output.makePage({ limit: 50, offset: 0, returned: 1, total: 1 });
    const env = output.successEnvelope({ command: 'memories ls', instance: null, value: output.result([{ content: long }], { page }), full: true });
    expect(env.data[0].content).toBe(long);
  });

  it('cuts table cells at 120 characters unless --full', () => {
    const text = output.formatTable([{ a: 'y'.repeat(200) }]);
    expect(text.split('\n')[2]).toBe(`${'y'.repeat(120)}… [+80 chars]`);
    expect(output.formatTable([{ a: 'y'.repeat(200) }], { full: true }).split('\n')[2]).toBe('y'.repeat(200));
  });
});

describe('BLOBs', () => {
  const bytes = Buffer.from([1, 2, 3, 255]);

  it('print as their size in JSON', () => {
    expect(output.prepareForJson({ embedding: bytes }).value).toEqual({ embedding: { blob: { bytes: 4 } } });
  });

  it('--blobs base64 and hex add the bytes, never cut', () => {
    expect(output.prepareForJson({ e: bytes }, { blobs: 'base64', cutAt: 2 }).value.e.blob).toEqual({ bytes: 4, base64: 'AQID/w==' });
    expect(output.prepareForJson({ e: bytes }, { blobs: 'hex' }).value.e.blob).toEqual({ bytes: 4, hex: '010203ff' });
  });

  it('print as <blob N bytes> in a table', () => {
    expect(output.formatTable([{ id: 'm1', embedding: bytes }])).toBe(
      ['id  embedding', '--  --------------', 'm1  <blob 4 bytes>'].join('\n'),
    );
  });
});

describe('the compact table', () => {
  it('measures 200,000 rows without overflowing the stack', () => {
    const rows = Array.from({ length: 200000 }, (_, i) => ({ x: i + 1 }));
    const text = output.formatTable(rows);
    expect(text.split('\n')).toHaveLength(200002);
    expect(text.endsWith('200000')).toBe(true);
  });

  it('widest takes the largest measure by a loop', () => {
    expect(output.widest(3, ['a', 'abcdef', 'ab'], (s) => s.length)).toBe(6);
    expect(output.widest(3, [], (s) => s.length)).toBe(3);
  });

  it('aligns columns, with no index column and no quotes', () => {
    expect(output.formatTable([{ name: 'Lorian', n: 1 }, { name: 'Riya', n: 12 }])).toBe(
      ['name    n', '------  --', 'Lorian  1', 'Riya    12'].join('\n'),
    );
  });
});

describe('the error envelope', () => {
  it('is { ok: false, command, instance, error: { code, message, hint, candidates, details }, warnings }', () => {
    const error = new CliError('AMBIGUOUS', '2 characters match "r".', {
      hint: 'Pass a full name or an id.',
      candidates: [{ id: 'a', name: 'Lorian' }, { id: 'b', name: 'Riya' }],
    });
    expect(output.errorEnvelope({ command: 'db find', instance: null, error })).toEqual({
      ok: false,
      command: 'db find',
      instance: null,
      error: {
        code: 'AMBIGUOUS',
        message: '2 characters match "r".',
        hint: 'Pass a full name or an id.',
        candidates: [{ id: 'a', name: 'Lorian' }, { id: 'b', name: 'Riya' }],
      },
      warnings: [],
    });
    expect(error.exitCode).toBe(4);
  });
});

describe('the sink', () => {
  function capture(opts) {
    const writes = { out: '', err: '' };
    const stdout = { write: (t) => { writes.out += t; }, isTTY: false };
    const stderr = { write: (t) => { writes.err += t; }, isTTY: false };
    return { sink: output.createOutput({ ...opts, stdout, stderr }), writes };
  }

  it('text mode: the result on stdout, notes and warnings on stderr', () => {
    const { sink, writes } = capture({});
    sink.line('a row');
    sink.note('a note');
    sink.warn('SOME_WARNING', 'careful');
    expect(writes.out).toBe('a row\n');
    expect(writes.err).toBe('a note\nWarning: careful\n');
    expect(sink.warnings).toEqual([{ code: 'SOME_WARNING', message: 'careful' }]);
  });

  it('--json: no text on stdout or stderr; warnings only in the envelope; notes on stderr', () => {
    const { sink, writes } = capture({ json: true });
    sink.line('a row');
    sink.write('raw');
    sink.table([{ a: 1 }]);
    sink.warn('SOME_WARNING', 'careful');
    sink.note('a note');
    expect(writes.out).toBe('');
    expect(writes.err).toBe('a note\n');
  });

  it('--quiet: no notes, no progress, no warnings in text', () => {
    const { sink, writes } = capture({ quiet: true });
    sink.note('a note');
    sink.progress('50%');
    sink.warn('W', 'careful');
    sink.errorLine('a failure');
    expect(writes.err).toBe('a failure\n');
  });

  it('progress is drawn only on a terminal', () => {
    const { sink, writes } = capture({});
    sink.progress('50%');
    expect(writes.err).toBe('');
  });

  it('a stream command writes NDJSON and no envelope', () => {
    const { sink, writes } = capture({ json: true });
    sink.streamItem({ a: 1 });
    sink.streamItem({ b: Buffer.from([1]) });
    expect(writes.out).toBe('{"a":1}\n{"b":{"blob":{"bytes":1}}}\n');
    expect(sink.streamed).toBe(true);
  });
});

describe('through the dispatcher', () => {
  it('--json prints exactly one envelope on stdout and nothing on stderr', async () => {
    const r = await runLine(['commands', '--json']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.json).toEqual(expect.objectContaining({ ok: true, command: 'commands', instance: null, warnings: [] }));
    expect(r.json.data.exitCodes.map((row) => row.exit)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('a usage error under --json is an error envelope on stdout, exit 2', async () => {
    const r = await runLine(['docs', 'lss', '--json']);
    expect(r.code).toBe(2);
    expect(r.json).toEqual(expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'UNKNOWN_COMMAND' }) }));
    expect(r.stderr).toBe('');
  });

  it('a usage error in text mode is Error/Hint on stderr and nothing on stdout', async () => {
    const r = await runLine(['docs', 'lss']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^Error: Unknown command "lss"/);
    expect(r.stderr).toMatch(/^Hint: /m);
  });

  it('help under --json is an envelope whose data is the text', async () => {
    const r = await runLine(['db', 'schema', '--help', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.text).toMatch(/^Usage: quilltap db schema/);
  });

  it('-v prints the bare version (lib/terminal/shell-init.ts reads it)', async () => {
    const r = await runLine(['-v']);
    expect(r.stdout).toMatch(/^\d+\.\d+\.\d+\S*\n$/);
  });

  it('a command with no JSON form refuses --json (exit 2)', async () => {
    const r = await runLine(['start', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('FLAG_CONFLICT');
  });
});

describe('DEFAULT_INSTANCE', () => {
  it('is a warning in the envelope when no instance was named, and silent in text', () => {
    jest.isolateModules(() => {
      jest.doMock('../db-helpers', () => ({
        resolveDataDirAndPassphrase: () => ({ root: '/x', dataDir: '/x/data', instanceName: 'Sandbox', source: 'registered-default' }),
      }));
      const { makeContext } = require('../cli/dispatch');
      const out = require('../cli/output');
      const writes = { err: '' };
      const sink = out.createOutput({ stdout: { write() {} }, stderr: { write: (t) => { writes.err += t; } } });
      const ctx = makeContext({ name: 'db chats', instance: 'all' }, {}, sink);
      ctx.instance();
      expect(sink.warnings).toEqual([{ code: 'DEFAULT_INSTANCE', message: expect.stringContaining('registered default instance ("Sandbox")') }]);
      expect(writes.err).toBe('');
      expect(out.instanceField(ctx.resolvedInstance())).toEqual({ name: 'Sandbox', source: 'registered-default' });
    });
  });

  it('is absent when the instance was named', () => {
    jest.isolateModules(() => {
      jest.doMock('../db-helpers', () => ({
        resolveDataDirAndPassphrase: () => ({ root: '/x', dataDir: '/x/data', instanceName: 'Sandbox', source: 'instance-flag' }),
      }));
      const { makeContext } = require('../cli/dispatch');
      const out = require('../cli/output');
      const sink = out.createOutput({ stdout: { write() {} }, stderr: { write() {} } });
      makeContext({ name: 'db chats', instance: 'all' }, { instance: 'Sandbox' }, sink).instance();
      expect(sink.warnings).toEqual([]);
    });
  });
});
