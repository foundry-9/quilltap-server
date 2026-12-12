/**
 * Two `instances` lines that name two things at once are usage errors (exit 2)
 * that change nothing: `restore-key <name>` with a different `-i`, and
 * `default <name> --clear`. Before the catalogue, `restore-key` refused `-i`
 * and `default` read only its first word, so neither could pick one of two
 * answers silently.
 *
 * @jest-environment node
 */

'use strict';

jest.mock('../instances', () => ({
  ...jest.requireActual('../instances'),
  setDefaultInstance: jest.fn(() => { throw new Error('CHANGED THE DEFAULT'); }),
  clearDefaultInstance: jest.fn(() => { throw new Error('CLEARED THE DEFAULT'); }),
}));
jest.mock('../dbkey-restore', () => ({
  restoreKey: jest.fn(async () => { throw new Error('REBUILT A KEY'); }),
}));

const instances = require('../instances');
const dbkeyRestore = require('../dbkey-restore');
const { run } = require('../cli/dispatch');
const { restoreKeyOptions } = require('../instances-commands');
const { parse } = require('./helpers/invoke');

let errors;

beforeEach(() => {
  errors = [];
  jest.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.clearAllMocks();
});

afterEach(() => jest.restoreAllMocks());

describe('instances restore-key with a name and -i', () => {
  it.each([
    [['instances', 'restore-key', 'Sandbox', '-i', 'Novel']],
    [['-i', 'Novel', 'instances', 'restore-key', 'Sandbox']],
    [['instances', 'restore-key', 'Sandbox', '--instance', 'Novel', '--yes']],
  ])('two different names exit 2 and rebuild nothing: %j', async (argv) => {
    expect(await run(argv)).toBe(2);
    expect(errors.join('\n')).toContain('Specify either an instance name or --instance, not both.');
    expect(dbkeyRestore.restoreKey).not.toHaveBeenCalled();
  });

  it('the same name both ways is one name', () => {
    expect(restoreKeyOptions(parse(['instances', 'restore-key', 'Sandbox', '-i', 'sandbox']), { instance: 'sandbox' }).name)
      .toBe('Sandbox');
  });

  it('-i alone names the instance', () => {
    expect(restoreKeyOptions(parse(['instances', 'restore-key', '-i', 'Novel']), { instance: 'Novel' }).name).toBe('Novel');
  });
});

describe('instances default with a name and --clear', () => {
  it.each([
    [['instances', 'default', 'Sandbox', '--clear']],
    [['instances', 'default', '--clear', 'Sandbox']],
  ])('exits 2 and changes nothing: %j', async (argv) => {
    expect(await run(argv)).toBe(2);
    expect(errors.join('\n')).toContain('Specify either an instance name or --clear, not both.');
    expect(instances.setDefaultInstance).not.toHaveBeenCalled();
    expect(instances.clearDefaultInstance).not.toHaveBeenCalled();
  });
});
