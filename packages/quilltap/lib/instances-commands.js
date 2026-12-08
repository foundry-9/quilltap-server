'use strict';

// CLI entry-point for `quilltap instances <verb> [...]`.

const fs = require('fs');
const path = require('path');
const readline = require('readline');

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
const { CliUsageError } = require('./cli/errors');

function promptLine(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function promptHiddenWithConfirm(label) {
  const first = await promptPassphrase(`${label}: `);
  if (!first) return '';
  const second = await promptPassphrase(`${label} (confirm): `);
  if (first !== second) {
    throw new Error('Passphrases did not match.');
  }
  return first;
}

function formatRow(name, instancePath, hasPassphrase, isDefault) {
  const tag = hasPassphrase ? '[passphrase set]' : '[no passphrase]';
  const marker = isDefault ? '*' : ' ';
  return `${marker} ${name.padEnd(20)}  ${tag.padEnd(18)}  ${instancePath}`;
}

function cmdList(opts = {}) {
  const entries = listInstances();
  if (opts.namesOnly) {
    // Hidden flag for completion: print one name per line
    for (const entry of entries) {
      console.log(entry.name);
    }
    return;
  }
  if (opts.json) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  console.log(`Instances file: ${getInstancesPath()}`);
  if (entries.length === 0) {
    console.log('No instances registered. Add one with `quilltap instances add <name>`.');
    return;
  }
  console.log('');
  console.log(`* ${'NAME'.padEnd(20)}  ${'PASSPHRASE'.padEnd(18)}  PATH`);
  for (const entry of entries) {
    console.log(formatRow(entry.name, entry.path, entry.hasPassphrase, entry.isDefault));
  }
}

function cmdShow(name) {
  if (!name) {
    console.error('Usage: quilltap instances show <name>');
    process.exit(1);
  }
  const inst = resolveInstance(name);
  console.log(`Name:        ${inst.name}`);
  console.log(`Path:        ${inst.path}`);
  console.log(`Passphrase:  ${inst.passphrase ? 'set' : 'not set'}`);

  const dataDir = path.join(inst.path, 'data');
  const dbkey = path.join(dataDir, 'quilltap.dbkey');
  const mainDb = path.join(dataDir, 'quilltap.db');
  console.log(`Data dir:    ${dataDir}${fs.existsSync(dataDir) ? '' : ' (missing)'}`);
  console.log(`.dbkey:      ${fs.existsSync(dbkey) ? 'present' : 'missing'}`);
  console.log(`quilltap.db: ${fs.existsSync(mainDb) ? 'present' : 'missing'}`);
}

function cmdPath() {
  console.log(getInstancesPath());
}

async function cmdAdd(args) {
  const [rawName, rawPath] = args;
  let name = rawName;
  let instancePath = rawPath;

  if (!name) {
    name = (await promptLine('Instance name: ')).trim();
    if (!name) {
      console.error('Aborted: no name provided.');
      process.exit(1);
    }
  }
  if (!instancePath) {
    instancePath = (await promptLine(`Path for "${name}" (instance root, contains data/files/logs): `)).trim();
    if (!instancePath) {
      console.error('Aborted: no path provided.');
      process.exit(1);
    }
  }

  const expanded = expandPath(instancePath);
  if (!fs.existsSync(expanded)) {
    const proceed = (await promptLine(`Path "${expanded}" does not exist. Save anyway? [y/N] `)).trim().toLowerCase();
    if (proceed !== 'y' && proceed !== 'yes') {
      console.error('Aborted.');
      process.exit(1);
    }
  }

  const wantPass = (await promptLine('Record a passphrase for this instance? [y/N] ')).trim().toLowerCase();
  let passphrase = '';
  if (wantPass === 'y' || wantPass === 'yes') {
    passphrase = await promptHiddenWithConfirm('Passphrase');
    if (!passphrase) {
      console.log('Empty passphrase — not recording one.');
    } else {
      const state = await verifyPassphrase(expanded, passphrase);
      if (state === 'valid') {
        console.log('Passphrase verified against .dbkey.');
      } else if (state === 'wrong') {
        console.error('Passphrase does not unlock this instance\'s .dbkey. Not saving.');
        process.exit(1);
      } else if (state === 'no-encryption') {
        console.error('This instance\'s .dbkey does not require a passphrase. Not saving.');
        process.exit(1);
      } else if (state === 'no-dbkey') {
        console.log('No .dbkey on disk yet — passphrase will be saved without verification.');
      }
    }
  }

  const key = upsertInstance(name, { instancePath, passphrase });
  console.log(`Saved instance "${key}" → ${getInstancesPath()}`);
}

function cmdRemove(args) {
  const [name] = args;
  if (!name) {
    console.error('Usage: quilltap instances remove <name>');
    process.exit(1);
  }
  const defaultBefore = getDefaultInstance();
  const key = removeInstance(name);
  console.log(`Removed instance "${key}".`);
  if (defaultBefore === key) {
    console.log('It was the default instance; the default is now cleared.');
  }
}

async function cmdSetPassphrase(args) {
  const [name] = args;
  if (!name) {
    console.error('Usage: quilltap instances set-passphrase <name>');
    process.exit(1);
  }
  const inst = resolveInstance(name);

  const wantClear = (await promptLine('Clear stored passphrase? [y/N] ')).trim().toLowerCase();
  if (wantClear === 'y' || wantClear === 'yes') {
    setInstancePassphrase(inst.name, '');
    console.log(`Cleared passphrase for "${inst.name}".`);
    return;
  }

  const passphrase = await promptHiddenWithConfirm('New passphrase');
  if (!passphrase) {
    console.log('Empty passphrase — not changing the existing entry. Use the "clear" prompt above to remove it.');
    return;
  }

  const state = await verifyPassphrase(inst.path, passphrase);
  if (state === 'valid') {
    console.log('Passphrase verified against .dbkey.');
  } else if (state === 'wrong') {
    console.error('Passphrase does not unlock this instance\'s .dbkey. Not saving.');
    process.exit(1);
  } else if (state === 'no-encryption') {
    console.error('This instance\'s .dbkey does not require a passphrase. Not saving.');
    process.exit(1);
  } else if (state === 'no-dbkey') {
    console.log('No .dbkey on disk yet — passphrase will be saved without verification.');
  }

  setInstancePassphrase(inst.name, passphrase);
  console.log(`Updated passphrase for "${inst.name}".`);
}

function cmdDefault({ name, clear = false, json = false }) {
  if (clear) {
    clearDefaultInstance();
    console.log('Cleared default instance.');
    return;
  }
  if (!name) {
    const current = getDefaultInstance();
    if (json) {
      console.log(JSON.stringify({ defaultInstance: current }));
    } else if (current) {
      console.log(current);
    } else {
      console.log('(none)');
    }
    return;
  }
  const key = setDefaultInstance(name);
  console.log(`Set default instance to "${key}".`);
}

function cmdRename(args) {
  if (args.length < 2) {
    console.error('Usage: quilltap instances rename <old> <new>');
    process.exit(1);
  }
  const [oldName, newName] = args;
  const { oldKey, newKey } = renameInstance(oldName, newName);
  console.log(`Renamed instance "${oldKey}" → "${newKey}".`);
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
    force: Boolean(f.force),
    yes: Boolean(f.yes),
  };
}

async function cmdRestoreKey(input, ctx) {
  const opts = { ...restoreKeyOptions(input, ctx.globals), resolve: (overrides) => ctx.instance(overrides) };
  if (!opts.name && !opts.dataDir) {
    console.error('Usage: quilltap instances restore-key <name> | --data-dir <instance-root>');
    process.exit(1);
  }
  const { restoreKey } = require('./dbkey-restore');
  await restoreKey(opts);
}

const handlers = {
  list: (input) => cmdList({ namesOnly: Boolean(input.flags['names-only']), json: Boolean(input.flags.json) }),
  show: (input) => cmdShow(input.args[0]),
  path: () => cmdPath(),
  add: (input) => cmdAdd(input.args),
  remove: (input) => cmdRemove(input.args),
  setPassphrase: (input) => cmdSetPassphrase(input.args),
  default: (input) => {
    if (input.args[0] && input.flags.clear) {
      throw new CliUsageError('FLAG_CONFLICT', 'Specify either an instance name or --clear, not both.');
    }
    return cmdDefault({ name: input.args[0], clear: Boolean(input.flags.clear), json: Boolean(input.flags.json) });
  },
  rename: (input) => cmdRename(input.args),
  restoreKey: cmdRestoreKey,
};

module.exports = { handlers, restoreKeyOptions };
