/**
 * `-i` means `--instance` under `quilltap memories`, as it does under every
 * other command (#488).
 *
 * `memories` used to read `-i` as `--ignore-case`, so `memories grep foo -i
 * Sandbox` searched the default instance, case-insensitively, with `Sandbox`
 * left over as a positional nobody read, and exited 0. Ignore-case is now
 * `-I` or `--ignore-case`, and a positional a verb does not take is an error.
 *
 * @jest-environment node
 */

'use strict';

// Opening an instance is the thing a stray positional must stop before; the
// mock makes "it got that far" visible instead of touching a real instance.
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => {
    throw new Error('OPENED_AN_INSTANCE');
  },
}));

const { options } = require('../memories-commands');
const { invoke, parse } = require('./helpers/invoke');

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});

afterEach(() => jest.restoreAllMocks());

describe('memories -i', () => {
  it('names the instance after the pattern', () => {
    const parsed = parse(['memories', 'grep', 'foo', '-i', 'Sandbox']);
    expect(parsed.globals.instance).toBe('Sandbox');
    expect(options(parsed).ignoreCase).toBe(false);
    expect(parsed.entry.name).toBe('memories grep');
    expect(parsed.args).toEqual(['foo']);
  });

  it('names the instance before the verb (`quilltap -i Sandbox memories ls`)', () => {
    const parsed = parse(['-i', 'Sandbox', 'memories', 'ls']);
    expect(parsed.globals.instance).toBe('Sandbox');
    expect(parsed.entry.name).toBe('memories ls');
    expect(parsed.args).toEqual([]);
  });

  it('reads the same as --instance', () => {
    expect(parse(['memories', 'ls', '-i', 'Novel']).globals).toEqual(parse(['memories', 'ls', '--instance', 'Novel']).globals);
  });
});

describe('memories ignore-case', () => {
  it.each([['-I'], ['--ignore-case']])('%s turns on ignore-case', (flag) => {
    const parsed = parse(['memories', 'grep', flag, 'needle']);
    expect(options(parsed).ignoreCase).toBe(true);
    expect(parsed.globals.instance).toBeUndefined();
    expect(parsed.args).toEqual(['needle']);
  });
});

describe('a positional the verb does not take', () => {
  it.each([
    [['ls', 'Sandbox']],
    [['status', 'extra']],
    [['validate', 'extra']],
    [['find', 'needle', 'Sandbox']],
    [['grep', 'needle', 'Sandbox']],
    [['show', 'abc12345', 'extra']],
    [['tree', 'abc12345', 'extra']],
    [['keystone', 'abc12345', 'extra']],
  ])('%j is refused before an instance is opened', async (args) => {
    await expect(invoke(['memories', ...args])).rejects.toThrow(/unexpected argument/i);
  });

  it('a verb that takes one positional still runs with one', async () => {
    await expect(invoke(['memories', 'grep', 'needle'])).rejects.toThrow('OPENED_AN_INSTANCE');
  });
});
