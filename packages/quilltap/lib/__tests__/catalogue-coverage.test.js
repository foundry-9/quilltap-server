/**
 * The catalogue is the only list of commands (spec 4.17 CLI surface §5.3):
 * every handler it names exists, every handler a command module exports is
 * named by an entry, every command the CLI had before it is in it, bin/ has no
 * command-name switch, and nothing in lib/ reads the command line itself.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { loadCatalogue } = require('../cli/catalogue');
const { GLOBAL_FLAGS } = require('../cli/args');
const { readSourceFiles, stripComments } = require('../../../../__tests__/helpers/source-tree');

const { entries, byName } = loadCatalogue();
const runnable = entries.filter((e) => e.handler);
const modules = [...new Set(runnable.map((e) => e.handler[0]))];

describe('the handlers', () => {
  it.each(runnable.map((e) => [e.name, e]))('%s names a handler that exists', (_name, entry) => {
    const [mod, exportName] = entry.handler;
    const loaded = require(`../${mod}`);
    expect(typeof (loaded.handlers || {})[exportName]).toBe('function');
  });

  it.each(modules)('every handler %s exports is named by an entry', (mod) => {
    const named = new Set(runnable.filter((e) => e.handler[0] === mod).map((e) => e.handler[1]));
    const exported = Object.keys(require(`../${mod}`).handlers || {});
    expect(exported.filter((h) => !named.has(h))).toEqual([]);
  });

  it('a module that exports handlers is a module the catalogue names', () => {
    const offenders = readSourceFiles({
      roots: ['packages/quilltap/lib'],
      extensions: ['.js'],
      exclude: [/\.generated\.js$/, /\/__tests__\//],
    })
      .filter(({ text }) => /module\.exports\s*=\s*\{[^}]*\bhandlers\b/.test(stripComments(text)))
      .map(({ rel }) => rel.replace(/^packages\/quilltap\/lib\//, '').replace(/\.js$/, ''))
      .filter((mod) => !modules.includes(mod));
    expect(offenders).toEqual([]);
  });
});

describe('every command the CLI had is in the catalogue', () => {
  // The commands bin/quilltap.js and the per-module parsers dispatched before
  // the catalogue (HEAD 76df4f15e), with the new `start`, `help` and `commands`.
  const BEFORE = [
    'start', 'help', 'commands',
    'db', 'db schema', 'db find', 'db chats', 'db messages', 'db logs', 'db message', 'db log', 'db memories',
    'db characters', 'db characters status', 'db characters archives', 'db characters archive',
    'db characters rehydrate', 'db characters export', 'db optimize', 'db backup', 'db integrity',
    'docs', 'docs list', 'docs show', 'docs files', 'docs ls', 'docs tree', 'docs read', 'docs export', 'docs scan',
    'docs find', 'docs grep', 'docs status', 'docs docker-mounts', 'docs reindex', 'docs embed', 'docs write',
    'docs delete', 'docs mkdir', 'docs move', 'docs copy', 'docs link', 'docs rmdir', 'docs mvdir',
    'sync',
    'memories', 'memories ls', 'memories find', 'memories grep', 'memories show', 'memories tree',
    'memories status', 'memories validate', 'memories keystone', 'memories maintain',
    'instances', 'instances list', 'instances show', 'instances path', 'instances add', 'instances remove',
    'instances set-passphrase', 'instances default', 'instances rename', 'instances restore-key',
    'logs', 'migrations', 'migrations status', 'migrations pending', 'migrations run',
    'maintenance', 'maintenance status', 'maintenance run', 'file-verify', 'completion',
    'memory-diff', 'recall-replay', 'anchor-probe',
    'themes', 'themes list', 'themes install', 'themes uninstall', 'themes validate', 'themes export',
    'themes create', 'themes search', 'themes update', 'themes registry', 'themes registry list',
    'themes registry add', 'themes registry remove', 'themes registry refresh', 'themes registry keygen',
    'themes registry sign',
  ];

  // Phase 4 (S4.P4) renamed some: `docs` is `stores` (a permanent second
  // name), and `sync`, `db chats`, `db characters …` and the three
  // diagnostics moved. Their old spellings ran as hidden aliases through
  // 4.19 and stopped in 4.20.0, so each is looked up under its new name.
  const RENAMED = {
    sync: 'stores sync',
    'db chats': 'chats ls',
    'db characters': 'characters status',
    'memory-diff': 'dev memory-diff',
    'recall-replay': 'dev recall-replay',
    'anchor-probe': 'dev anchor-probe',
  };
  const nowNamed = (name) => RENAMED[name] || name.replace(/^db characters\b/, 'characters').replace(/^docs\b/, 'stores');

  it.each(BEFORE)('%s', (name) => {
    expect(byName.has(nowNamed(name))).toBe(true);
  });

  it.each(Object.keys(RENAMED).concat('db characters archive'))('%s is no longer a command', (name) => {
    expect(byName.has(name)).toBe(false);
  });

  it('and the old synonyms still reach their commands', () => {
    const aliases = (name) => byName.get(name).aliases;
    expect(aliases('stores')).toContain('docs');
    expect(aliases('stores ls')).toContain('dir');
    expect(aliases('instances list')).toContain('ls');
    expect(aliases('instances path')).toContain('where');
    expect(aliases('instances add')).toContain('create');
    expect(aliases('instances remove')).toEqual(expect.arrayContaining(['rm', 'delete']));
    expect(aliases('instances set-passphrase')).toContain('passphrase');
    expect(aliases('instances restore-key')).toContain('rebuild-key');
  });
});

describe('the entries are well formed', () => {
  it.each(entries.map((e) => [e.name, e]))('%s', (_name, entry) => {
    expect(typeof entry.summary).toBe('string');
    if (entry.name.split(' ').length === 1) expect(['everyday', 'data', 'maintenance', 'developer']).toContain(entry.group);
    if (entry.handler) {
      expect(['read', 'write', 'destructive']).toContain(entry.effect);
      expect(['never', 'optional', 'always']).toContain(entry.needsServer);
      expect(['all', 'no-registered-default', 'explicit-only', 'none']).toContain(entry.instance);
      expect(entry.examples.length).toBeGreaterThan(0);
    }
    const globalNames = new Set(GLOBAL_FLAGS.flatMap((f) => [f.name, f.short].filter(Boolean)));
    for (const flag of entry.flags) {
      // A command flag never shadows a global one.
      expect(globalNames.has(flag.name)).toBe(false);
      if (flag.short) expect(globalNames.has(flag.short)).toBe(false);
      expect(['boolean', 'string', 'integer', 'number', 'enum', 'time']).toContain(flag.type);
    }
  });
});

describe('nothing else parses the command line', () => {
  it('bin/quilltap.js has no command-name switch', () => {
    const bin = stripComments(fs.readFileSync(path.join(__dirname, '..', '..', 'bin', 'quilltap.js'), 'utf8'));
    expect(bin).not.toMatch(/\bswitch\s*\(|\bcase\s+['"]/);
    const topWords = entries.filter((e) => !e.name.includes(' ')).map((e) => e.name);
    const named = topWords.filter((w) => new RegExp(`['"\`]${w}['"\`]`).test(bin));
    expect(named).toEqual([]);
  });

  it('no file in lib/ reads process.argv (the lock record\'s argv[0], the node binary, aside)', () => {
    const offenders = readSourceFiles({
      roots: ['packages/quilltap/lib', 'packages/quilltap/bin'],
      extensions: ['.js'],
      exclude: [/\.generated\.js$/, /\/__tests__\//],
    })
      .flatMap(({ rel, text }) => stripComments(text).split('\n')
        .map((line, i) => ({ rel, line, n: i + 1 })))
      .filter(({ rel, line }) => /process\.argv/.test(line) &&
        !/process\.argv\[0\]/.test(line) &&
        rel !== 'packages/quilltap/bin/quilltap.js')
      .map(({ rel, n }) => `${rel}:${n}`);
    expect(offenders).toEqual([]);
  });

  it('only lib/cli/dispatch.js resolves an instance', () => {
    const offenders = readSourceFiles({
      roots: ['packages/quilltap/lib', 'packages/quilltap/bin'],
      extensions: ['.js'],
      exclude: [/\.generated\.js$/, /\/__tests__\//],
    })
      .filter(({ rel, text }) => /resolveDataDirAndPassphrase\s*\(/.test(stripComments(text)) &&
        rel !== 'packages/quilltap/lib/cli/dispatch.js' &&
        // its definition
        rel !== 'packages/quilltap/lib/db-helpers.js')
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });
});
