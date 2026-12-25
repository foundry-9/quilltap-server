import { describe, expect, it } from 'vitest';

import type { ConsoleMessage } from './console-data';
import { liveSqlCall, transcriptRows } from './transcript';

const SQL = JSON.stringify({ toolName: 'run_sql', success: true, result: '{"columns":["n"],"rows":[{"n":1}],"rowCount":1}', arguments: { sql: 'SELECT 1 AS n' } });
const message = (id: string, role: string | null, content: string, more: Partial<ConsoleMessage> = {}): ConsoleMessage => ({ id, role, content, ...more });
const kinds = (messages: ConsoleMessage[], writing = false) => transcriptRows(messages, { writing, title: 'The Lamp' }).map((row) => `${row.id}:${row.kind}`);

describe('transcriptRows', () => {
  it('interleaves thinking, queries and answers, and leaves out what is not for a reader', () => {
    expect(
      kinds([
        message('a', 'USER', 'How many?'),
        message('b', 'assistant', '', { reasoningContent: 'Best look.' }),
        message('c', 'TOOL', SQL),
        message('d', 'TOOL', JSON.stringify({ toolName: 'search', success: true, result: 'x' })),
        message('e', 'TOOL', 'not json'),
        message('f', null, ''),
        message('g', 'ASSISTANT', ' '),
        message('h', 'ASSISTANT', 'One.'),
      ]),
    ).toEqual(['a:bubble', 'b:thinking', 'c:sql', 'h:bubble']);
  });

  it('draws a writing conversation by what each message is', () => {
    const messages = [
      message('a', 'ASSISTANT', 'Looking.'),
      message('b', 'TOOL', SQL),
      message('c', 'ASSISTANT', '# One', { systemKind: 'writing-output' }),
      message('d', 'ASSISTANT', 'The budget is spent.'),
      message('e', 'ASSISTANT', '# Two', { systemKind: 'writing-output' }),
    ];
    expect(kinds(messages, true)).toEqual(['a:notes', 'b:sql', 'c:output', 'd:notice', 'e:output']);
    const rows = transcriptRows(messages, { writing: true, title: 'The Lamp' });
    expect(rows.flatMap((row) => (row.kind === 'output' ? row.filename : []))).toEqual(['the-lamp.md', 'the-lamp-2.md']);
  });

  it('keeps only attachments the server has resolved', () => {
    const file = { id: 'f', filename: 'a.txt', mimeType: 'text/plain', isImage: false, path: 'a.txt', mountPointId: 'm', missing: false };
    expect(transcriptRows([message('a', 'USER', '', { attachments: ['raw-id', file] })], { writing: false, title: null })).toMatchObject([{ attachments: [file] }]);
  });
});

describe('liveSqlCall', () => {
  it('waits, then has the rows or the reason', () => {
    const call = { name: 'run_sql', arguments: { sql: 'SELECT 1', database: 'llm-logs' }, pending: true };
    expect(liveSqlCall(call)).toMatchObject({ pending: true, sql: 'SELECT 1', database: 'llm-logs', errorText: null });
    expect(liveSqlCall({ ...call, pending: false, success: true, result: { rowCount: 2 } })).toMatchObject({ success: true, envelope: { rowCount: 2 }, errorText: null });
    expect(liveSqlCall({ ...call, pending: false, success: false, error: 'no such table' }).errorText).toBe('no such table');
    expect(liveSqlCall({ ...call, arguments: {}, pending: false, success: false, error: ' ' })).toMatchObject({ sql: null, database: 'main', errorText: 'The query failed.' });
  });
});
