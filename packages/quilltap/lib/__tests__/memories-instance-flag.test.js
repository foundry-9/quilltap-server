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

const { parseFlags, memoriesCommand } = require('../memories-commands');

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});

afterEach(() => jest.restoreAllMocks());

describe('memories -i', () => {
  it('names the instance after the pattern', () => {
    const { flags, positional } = parseFlags(['grep', 'foo', '-i', 'Sandbox']);
    expect(flags.instance).toBe('Sandbox');
    expect(flags.ignoreCase).toBe(false);
    expect(positional).toEqual(['grep', 'foo']);
  });

  it('names the instance before the verb (as bin hands it over from `quilltap -i Sandbox memories ls`)', () => {
    const { flags, positional } = parseFlags(['-i', 'Sandbox', 'ls']);
    expect(flags.instance).toBe('Sandbox');
    expect(positional).toEqual(['ls']);
  });

  it('reads the same as --instance', () => {
    expect(parseFlags(['ls', '-i', 'Novel']).flags).toEqual(parseFlags(['ls', '--instance', 'Novel']).flags);
  });
});

describe('memories ignore-case', () => {
  it.each([['-I'], ['--ignore-case']])('%s turns on ignore-case', (flag) => {
    const { flags, positional } = parseFlags(['grep', flag, 'needle']);
    expect(flags.ignoreCase).toBe(true);
    expect(flags.instance).toBe('');
    expect(positional).toEqual(['grep', 'needle']);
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
    await expect(memoriesCommand(args)).rejects.toThrow(/unexpected argument/i);
  });

  it('a verb that takes one positional still runs with one', async () => {
    await expect(memoriesCommand(['grep', 'needle'])).rejects.toThrow('OPENED_AN_INSTANCE');
  });
});
