/**
 * Linking a native module into the downloaded server's `node_modules`. The
 * link outlives the CLI install it points into, so a start has to notice one
 * that leads nowhere and make it again.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { linkModuleInto } = require('../native-modules');
const output = require('../cli/output');

let dir;
let nodeModules;
let source;
let link;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-link-'));
  nodeModules = path.join(dir, 'server', 'node_modules');
  fs.mkdirSync(nodeModules, { recursive: true });
  source = path.join(dir, 'cli', 'driver');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), '{"name":"driver"}');
  link = path.join(nodeModules, 'better-sqlite3');
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const leadsToSource = () => fs.realpathSync(link) === fs.realpathSync(source);

it('makes the link, scoped names included, and leaves a good one alone', () => {
  expect(linkModuleInto(nodeModules, 'better-sqlite3', source)).toBe(true);
  expect(leadsToSource()).toBe(true);
  const made = fs.lstatSync(link).ino;
  expect(linkModuleInto(nodeModules, 'better-sqlite3', source)).toBe(true);
  expect(fs.lstatSync(link).ino).toBe(made);

  expect(linkModuleInto(nodeModules, '@img/sharp-x', source)).toBe(true);
  expect(fs.existsSync(path.join(nodeModules, '@img', 'sharp-x', 'package.json'))).toBe(true);
});

it('replaces a link that leads nowhere', () => {
  fs.symlinkSync(path.join(dir, 'removed-install', 'driver'), link, 'dir');
  expect(linkModuleInto(nodeModules, 'better-sqlite3', source)).toBe(true);
  expect(leadsToSource()).toBe(true);
});

it('replaces a link to another install without touching that install', () => {
  const other = path.join(dir, 'other', 'driver');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'package.json'), '{}');
  fs.symlinkSync(other, link, 'dir');
  expect(linkModuleInto(nodeModules, 'better-sqlite3', source)).toBe(true);
  expect(leadsToSource()).toBe(true);
  expect(fs.existsSync(path.join(other, 'package.json'))).toBe(true);
});

it('names the remedy when the link cannot be made', () => {
  const warn = jest.fn();
  jest.spyOn(output, 'out').mockReturnValue({ warn });
  jest.spyOn(fs, 'symlinkSync').mockImplementation(() => {
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  });
  expect(linkModuleInto(nodeModules, 'better-sqlite3', source)).toBe(false);
  expect(warn).toHaveBeenCalledWith('SYMLINK_FAILED', expect.stringMatching(/EPERM.*quilltap --update/s), expect.anything());
});
