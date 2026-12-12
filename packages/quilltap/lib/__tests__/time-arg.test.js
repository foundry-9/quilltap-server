/**
 * `memories --since` and `--until` go through `lib/cli/time.js` (#497).
 *
 * The raw value used to be compared as a string with the ISO `createdAt`
 * column, so `--since yesterday` (`'y'` sorts after `'2'`) matched nothing and
 * the command exited 0 with an empty list.
 *
 * @jest-environment node
 */

'use strict';

const { parseTimeArg } = require('../cli/time');
const { options, buildWhereClause } = require('../memories-commands');
const { run } = require('../cli/dispatch');
const { parse } = require('./helpers/invoke');

// Wednesday 10 June 2026, 15:30 UTC. The suite runs with TZ=UTC (jest.config).
const NOW = new Date('2026-06-10T15:30:00.000Z');

describe('parseTimeArg', () => {
  it.each([
    ['2026-03-01', '2026-03-01T00:00:00.000Z'],
    ['2026-03-01T12:00:00Z', '2026-03-01T12:00:00.000Z'],
    ['2026-03-01T12:00:00.250+02:00', '2026-03-01T10:00:00.250Z'],
    ['now', '2026-06-10T15:30:00.000Z'],
    ['today', '2026-06-10T00:00:00.000Z'],
    ['yesterday', '2026-06-09T00:00:00.000Z'],
    ['7d', '2026-06-03T15:30:00.000Z'],
    ['12h', '2026-06-10T03:30:00.000Z'],
    ['30m', '2026-06-10T15:00:00.000Z'],
    ['2w', '2026-05-27T15:30:00.000Z'],
    ['YESTERDAY', '2026-06-09T00:00:00.000Z'],
  ])('%s → %s', (input, expected) => {
    expect(parseTimeArg(input, { now: NOW })).toBe(expected);
  });

  it.each(['yesterdy', 'last week', '2026-13-01', '2026-02-30', '7 days', '', 'd', '-3d', '1700000000'])(
    'refuses %p and names the accepted forms',
    (input) => {
      expect(() => parseTimeArg(input, { now: NOW, flag: '--since' })).toThrow(/--since.*(YYYY-MM-DD|today)/s);
    }
  );
});

describe('memories --since / --until', () => {
  let exitSpy;
  let errors;

  beforeEach(() => {
    errors = [];
    jest.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });
    exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([['--since'], ['--until']])('%s with an unreadable value exits 2 (a usage error) with a message', async (flag) => {
    expect(await run(['memories', 'ls', flag, 'last tuesday'])).toBe(2);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain(flag);
  });

  it('binds an ISO timestamp, not the word, into the query', () => {
    const flags = options(parse(['memories', 'ls', '--since', 'yesterday', '--until', '2026-12-31']));
    const { where, params } = buildWhereClause(null, flags);
    expect(where).toContain('m.createdAt >= ?');
    expect(where).toContain('m.createdAt <= ?');
    expect(params).toHaveLength(2);
    expect(params[0]).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    expect(params[1]).toBe('2026-12-31T00:00:00.000Z');
  });
});
