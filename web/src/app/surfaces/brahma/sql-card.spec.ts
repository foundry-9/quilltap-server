import { describe, expect, it } from 'vitest';

import type { BrahmaSqlToolCallData } from '@/lib/ui/brahma-console/sql-tool-call';

import { ConsoleSqlCard } from './sql-card';
import { configure, mountPiece, seen, server, tidy, words } from './testing';

tidy();

async function card(call: Partial<BrahmaSqlToolCallData>) {
  server();
  configure();
  const { element } = await mountPiece(ConsoleSqlCard, { call: { success: true, sql: 'SELECT *\n  FROM lamps', database: 'main', envelope: null, errorText: null, ...call } });
  return { element, summary: element.querySelector('summary')!, result: element.querySelectorAll('details')[2] };
}

describe('a query’s card', () => {
  it('is folded to one line, and opens on the query and its rows', async () => {
    const { element, summary, result } = await card({
      envelope: { columns: ['name', 'lit'], rows: [{ name: 'Brass', lit: null }, { name: 'Tin', lit: { by: 'Ada' } }], rowCount: 2, truncated: true },
    });
    expect(element.querySelector('details')!.open).toBe(false);
    expect(summary.getAttribute('aria-label')).toBe('Ran SQL on main: 2 rows');
    expect(words(summary.querySelector('.qt-tool-card-preview'))).toBe('SELECT * FROM lamps');
    await seen(() => expect(words(element.querySelector('pre'))).toContain('FROM lamps'));
    expect([...element.querySelectorAll('th')].map(words)).toEqual(['name', 'lit']);
    expect([...element.querySelectorAll('td')].map(words)).toEqual(['Brass', 'NULL', 'Tin', '{"by":"Ada"}']);
    expect(words(result)).toContain('2 rows · truncated at the row cap');
  });

  it('says it is running', async () => {
    const running = await card({ success: false, pending: true });
    expect(running.summary.getAttribute('aria-label')).toBe('Running SQL on main: Running…');
    expect(words(running.result)).toContain('Consulting the stacks…');
  });
  it('says that nothing came back', async () => {
    const { summary, result } = await card({ envelope: { columns: ['a'], rows: [], rowCount: 0 } });
    expect(words(summary)).toContain('0 rows');
    expect(words(result)).toContain('No rows returned.');
  });
  it('says why it failed', async () => {
    const { summary, result } = await card({ success: false, sql: null, errorText: 'Error: no such table: lamps' });
    expect(words(summary)).toContain('Failed');
    expect(words(result ?? summary.parentElement)).toContain('Error: no such table: lamps');
  });

  it('shows an answer it cannot read as it came, not as no rows', async () => {
    const { summary, result } = await card({ errorText: '{"columns": [' });
    expect(words(summary)).toContain('Unreadable');
    expect(words(result)).toContain('{"columns": [');
    expect(words(result)).not.toContain('No rows returned.');
  });
});
