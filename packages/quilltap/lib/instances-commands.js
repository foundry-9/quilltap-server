'use strict';

// CLI entry-point for `quilltap instances <verb> [...]`.

const fs = require('fs');
const path = require('path');

const {
  getInstancesPath,
  listInstances,
  readInstances,
  resolveInstance,
  upsertInstance,
  removeInstance,
  setInstancePassphrase,
  setDefaultInstance,
  clearDefaultInstance,
  getDefaultInstance,
  renameInstance,
  verifyPassphrase,
  expandPath,
} = require('./instances');
const { promptPassphrase } = require('./db-helpers');
const { CliError, CliUsageError } = require('./cli/errors');
const { out } = require('./cli/output');

// Questions go through the CLI's one door (lib/cli/input.js): under
// --no-input, or with stdin not a terminal, a question fails INPUT_REQUIRED.
const { askLine } = require('./cli/input');

async function promptHiddenWithConfirm(label) {
  const first = await promptPassphrase(`${label}: `);
  if (!first) return '';
  const second = await promptPassphrase(`${label} (confirm): `);
  if (first !== second) {
    throw new CliError('BAD_VALUE', 'Passphrases did not match.');
  }
  return first;
}

/**
 * Say what checking a passphrase against the .dbkey found; refuse (BAD_VALUE,
 * exit 2) when it cannot be the right one.
 */
function reportPassphraseCheck(state) {
  const o = out();
  if (state === 'valid') {
    o.line('Passphrase verified against .dbkey.');
  } else if (state === 'wrong') {
    throw new CliError('BAD_VALUE', 'Passphrase does not unlock this instance\'s .dbkey. Not saving.');
  } else if (state === 'no-encryption') {
    throw new CliError('BAD_VALUE', 'This instance\'s .dbkey does not require a passphrase. Not saving.');
  } else if (state === 'no-dbkey') {
    o.line('No .dbkey on disk yet — passphrase will be saved without verification.');
  }
}

function formatRow(name, instancePath, hasPassphrase, isDefault) {
  const tag = hasPassphrase ? '[passphrase set]' : '[no passphrase]';
  const marker = isDefault ? '*' : ' ';
  return `${marker} ${name.padEnd(20)}  ${tag.padEnd(18)}  ${instancePath}`;
}

/** `data`: the registered instances, `[{ name, path, expandedPath, hasPassphrase, isDefault }]`. */
function cmdList(opts = {}) {
  const o = out();
  const entries = listInstances();
  if (opts.namesOnly) {
    // Hidden flag for completion: print one name per line
    if (!o.json) for (const entry of entries) o.line(entry.name);
    return entries.map((e) => e.name);
  }
  if (o.json) return entries;
  o.line(`Instances file: ${getInstancesPath()}`);
  if (entries.length === 0) {
    o.line('No instances registered. Add one with `quilltap instances add <name>`.');
    return entries;
  }
  o.line('');
  o.line(`* ${'NAME'.padEnd(20)}  ${'PASSPHRASE'.padEnd(18)}  PATH`);
  for (const entry of entries) {
    o.line(formatRow(entry.name, entry.path, entry.hasPassphrase, entry.isDefault));
  }
  return entries;
}

/** `data`: `{ name, path, hasPassphrase, dataDir, dataDirExists, dbkeyPresent, mainDbPresent }`. */
function cmdShow(name) {
  if (!name) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances show <name>');
  }
  const o = out();
  const inst = resolveInstance(name);
  const dataDir = path.join(inst.path, 'data');
  const data = {
    name: inst.name,
    path: inst.path,
    hasPassphrase: Boolean(inst.passphrase),
    dataDir,
    dataDirExists: fs.existsSync(dataDir),
    dbkeyPresent: fs.existsSync(path.join(dataDir, 'quilltap.dbkey')),
    mainDbPresent: fs.existsSync(path.join(dataDir, 'quilltap.db')),
  };
  if (o.json) return data;
  o.line(`Name:        ${data.name}`);
  o.line(`Path:        ${data.path}`);
  o.line(`Passphrase:  ${data.hasPassphrase ? 'set' : 'not set'}`);
  o.line(`Data dir:    ${dataDir}${data.dataDirExists ? '' : ' (missing)'}`);
  o.line(`.dbkey:      ${data.dbkeyPresent ? 'present' : 'missing'}`);
  o.line(`quilltap.db: ${data.mainDbPresent ? 'present' : 'missing'}`);
  return data;
}

/** `data`: `{ path }`, the registry file. */
function cmdPath() {
  const file = getInstancesPath();
  if (!out().json) out().line(file);
  return { path: file };
}

/** `data`: `{ name, path, passphraseRecorded }`. */
async function cmdAdd(args, options = {}) {
  const o = out();
  const [rawName, rawPath] = args;
  let name = rawName;
  let instancePath = rawPath;

  if (!name) {
    name = (await askLine('Instance name: ')).trim();
    if (!name) {
      throw new CliError('MISSING_ARGUMENT', 'Aborted: no name provided.');
    }
  }
  if (!instancePath) {
    instancePath = (await askLine(`Path for "${name}" (instance root, contains data/files/logs): `)).trim();
    if (!instancePath) {
      throw new CliError('MISSING_ARGUMENT', 'Aborted: no path provided.');
    }
  }

  const expanded = expandPath(instancePath);
  if (!fs.existsSync(expanded)) {
    const proceed = (await askLine(`Path "${expanded}" does not exist. Save anyway? [y/N] `)).trim().toLowerCase();
    if (proceed !== 'y' && proceed !== 'yes') {
      throw new CliError('ERROR', 'Aborted.');
    }
  }

  // The passphrase: the global --passphrase-file (or --passphrase) records
  // it, --no-passphrase records none, and otherwise the question is asked. A
  // run that asks no questions never takes "none" by default (§5.5): it
  // needs one of the two.
  const given = typeof options.passphrase === 'string' && options.passphrase !== '';
  if (given && options.noPassphrase) {
    throw new CliUsageError('FLAG_CONFLICT', 'Specify either a passphrase (--passphrase-file) or --no-passphrase, not both.');
  }
  let wantPass = 'n';
  let passphrase = '';
  if (given) {
    passphrase = options.passphrase;
    const state = await verifyPassphrase(expanded, passphrase);
    reportPassphraseCheck(state);
  } else if (!options.noPassphrase) {
    wantPass = (await askLine('Record a passphrase for this instance? [y/N] ', {
      what: 'Whether to record a passphrase',
      hint: 'Pass --passphrase-file <path> to record one, or --no-passphrase to record none.',
    })).trim().toLowerCase();
  }
  if (wantPass === 'y' || wantPass === 'yes') {
    passphrase = await promptHiddenWithConfirm('Passphrase');
    if (!passphrase) {
      o.line('Empty passphrase — not recording one.');
    } else {
      const state = await verifyPassphrase(expanded, passphrase);
      reportPassphraseCheck(state);
    }
  }

  const key = upsertInstance(name, { instancePath, passphrase });
  o.line(`Saved instance "${key}" → ${getInstancesPath()}`);
  return { name: key, path: instancePath.trim(), passphraseRecorded: Boolean(passphrase) };
}

/** `data`: `{ name, wasDefault }`. */
function cmdRemove(args) {
  const o = out();
  const [name] = args;
  if (!name) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances remove <name>');
  }
  const defaultBefore = getDefaultInstance();
  const key = removeInstance(name);
  o.line(`Removed instance "${key}".`);
  if (defaultBefore === key) {
    o.line('It was the default instance; the default is now cleared.');
  }
  return { name: key, wasDefault: defaultBefore === key };
}

/** `data`: `{ name, passphrase: 'cleared' | 'unchanged' | 'set' }`. */
async function cmdSetPassphrase(args) {
  const o = out();
  const [name] = args;
  if (!name) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances set-passphrase <name>');
  }
  const inst = resolveInstance(name);

  const wantClear = (await askLine('Clear stored passphrase? [y/N] ')).trim().toLowerCase();
  if (wantClear === 'y' || wantClear === 'yes') {
    setInstancePassphrase(inst.name, '');
    o.line(`Cleared passphrase for "${inst.name}".`);
    return { name: inst.name, passphrase: 'cleared' };
  }

  const passphrase = await promptHiddenWithConfirm('New passphrase');
  if (!passphrase) {
    o.line('Empty passphrase — not changing the existing entry. Use the "clear" prompt above to remove it.');
    return { name: inst.name, passphrase: 'unchanged' };
  }

  const state = await verifyPassphrase(inst.path, passphrase);
  reportPassphraseCheck(state);

  setInstancePassphrase(inst.name, passphrase);
  o.line(`Updated passphrase for "${inst.name}".`);
  return { name: inst.name, passphrase: 'set' };
}

/** `data`: `{ defaultInstance }`, the default after the command (null when none). */
function cmdDefault({ name, clear = false }) {
  const o = out();
  if (clear) {
    clearDefaultInstance();
    o.line('Cleared default instance.');
    return { defaultInstance: null };
  }
  if (!name) {
    const current = getDefaultInstance();
    if (!o.json) o.line(current || '(none)');
    return { defaultInstance: current };
  }
  const key = setDefaultInstance(name);
  o.line(`Set default instance to "${key}".`);
  return { defaultInstance: key };
}

/** `data`: `{ oldName, newName }`. */
function cmdRename(args) {
  if (args.length < 2) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances rename <old> <new>');
  }
  const [oldName, newName] = args;
  const { oldKey, newKey } = renameInstance(oldName, newName);
  out().line(`Renamed instance "${oldKey}" → "${newKey}".`);
  return { oldName: oldKey, newName: newKey };
}

// Rebuild the instance's .dbkey from the pepper — see lib/dbkey-restore.js
// for why the pepper never arrives as a flag and why the write is proved first.
/**
 * `instances restore-key <name> | --data-dir <root>`. The instance is
 * resolved through the dispatcher (`ctx.instance`), with the catalogue
 * entry's 'explicit-only' fallbacks; the name may also come from -i.
 */
/** What restore-key reads: its name (or -i), the global -d and --passphrase, and its flags. */
function restoreKeyOptions(input, globals) {
  const f = input.flags;
  const named = input.args[0] || '';
  // A destructive command never picks one of two names: the argument and -i
  // must agree (names are not case-sensitive), as a name and -d may not meet.
  if (named && globals.instance && named.toLowerCase() !== String(globals.instance).toLowerCase()) {
    throw new CliUsageError('FLAG_CONFLICT', 'Specify either an instance name or --instance, not both.');
  }
  return {
    name: named || globals.instance || '',
    dataDir: globals.dataDir || '',
    passphrase: globals.passphrase,
    noPassphrase: Boolean(f['no-passphrase']),
    write: Boolean(f.write),
  };
}

async function cmdRestoreKey(input, ctx) {
  const opts = { ...restoreKeyOptions(input, ctx.globals), guard: ctx, resolve: (overrides) => ctx.instance(overrides) };
  if (!opts.name && !opts.dataDir) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances restore-key <name> | --data-dir <instance-root>');
  }
  const { restoreKey } = require('./dbkey-restore');
  return restoreKey(opts);
}

const handlers = {
  list: (input) => cmdList({ namesOnly: Boolean(input.flags['names-only']) }),
  show: (input) => cmdShow(input.args[0]),
  path: () => cmdPath(),
  add: (input, ctx) => cmdAdd(input.args, {
    passphrase: ctx && ctx.globals ? ctx.globals.passphrase : undefined,
    noPassphrase: Boolean(input.flags['no-passphrase']),
  }),
  remove: (input) => cmdRemove(input.args),
  setPassphrase: (input) => cmdSetPassphrase(input.args),
  default: (input) => {
    if (input.args[0] && input.flags.clear) {
      throw new CliUsageError('FLAG_CONFLICT', 'Specify either an instance name or --clear, not both.');
    }
    return cmdDefault({ name: input.args[0], clear: Boolean(input.flags.clear) });
  },
  rename: (input) => cmdRename(input.args),
  restoreKey: cmdRestoreKey,
};

module.exports = { handlers, restoreKeyOptions };
