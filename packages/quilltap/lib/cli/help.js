'use strict';

/**
 * Help text and `quilltap commands`, generated from the catalogue. Nothing
 * here resolves an instance, reads a lock, opens a database or loads a
 * command module: help runs nothing (#489).
 */

const fs = require('fs');
const path = require('path');
const { loadCatalogue } = require('./catalogue');
const { GLOBAL_FLAGS } = require('./args');
const { EXIT_TABLE } = require('./errors');

const WIDTH = 78;

function version() {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf-8'));
  return pkg.version;
}

function wrap(text, indent = '') {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = indent;
  for (const w of words) {
    if (line.trim() && line.length + 1 + w.length > WIDTH) {
      lines.push(line);
      line = indent + w;
    } else {
      line = line.trim() ? `${line} ${w}` : indent + w;
    }
  }
  if (line.trim()) lines.push(line);
  return lines.join('\n');
}

/** Two columns: a left cell padded to the widest, then the wrapped summary. */
function columns(rows) {
  if (rows.length === 0) return '';
  const left = Math.min(Math.max(...rows.map(([l]) => l.length)) + 2, 34);
  return rows
    .map(([l, r]) => {
      const pad = l.length + 2 > left ? `${l}\n${' '.repeat(left + 2)}` : l.padEnd(left);
      const body = wrap(r, ' '.repeat(left + 2)).trimStart();
      return `  ${pad}${body}`;
    })
    .join('\n');
}

function flagLabel(flag) {
  const long = `--${flag.name}`;
  const named = flag.short ? `-${flag.short}, ${long}` : `    ${long}`;
  return flag.type === 'boolean' ? named : `${named} <${flag.value || 'value'}>`;
}

/** A child's row in a "Commands:" list: its word, and its grammar when that is short. */
function commandCell(child) {
  const word = child.path[child.path.length - 1];
  const grammar = (child.entry.grammar || '').split('\n')[0];
  return grammar && grammar.length <= 24 ? `${word} ${grammar}` : word;
}

const SERVER_WORDS = {
  never: 'not needed',
  optional: 'used by some forms (see above)',
  always: 'the running server is required',
};

/** The effect line of a command's help: its class, what raises it, and its guard (§5.5). */
function effectLine(e) {
  if (e.dynamicEffect) {
    return 'read for a statement that reads; a statement that changes data is destructive, needs --write, and is refused by --read-only.';
  }
  const raised = Object.entries(e.raises || {}).map(([k, c]) => `${k.startsWith('<') ? k : `--${k}`} makes it ${c}`);
  const parts = [`${e.effect}${raised.length ? ` (${raised.join('; ')})` : ''}.`];
  if (e.effect === 'destructive' || e.writeGuard === true) parts.push('Needs --write.');
  else if (typeof e.writeGuard === 'string') parts.push(`With --${e.writeGuard}, it needs --write.`);
  else {
    const lifts = Object.entries(e.raises || {}).filter(([k, c]) => c === 'destructive' && k !== 'write').map(([k]) => `--${k}`);
    if (lifts.length) parts.push(`With ${lifts.join(' or ')}, it needs --write.`);
  }
  if (e.effect !== 'read') parts.push('--read-only refuses it.');
  else if (raised.length) parts.push('--read-only refuses those forms.');
  return parts.join(' ');
}

function nodeFor(words) {
  const { root } = loadCatalogue();
  let node = root;
  for (const w of words) {
    const next = node.children &&
      (node.children.get(w) || [...node.children.values()].find((c) => (c.entry.aliases || []).includes(w)));
    if (!next) return null;
    node = next;
  }
  return node;
}

function globalOptionsBlock() {
  return columns(GLOBAL_FLAGS.filter((f) => !f.hidden).map((f) => [flagLabel(f), f.summary]));
}

function topHelp() {
  const { root, groups } = loadCatalogue();
  const out = [];
  out.push('Quilltap - self-hosted AI workspace');
  out.push('');
  out.push('Usage: quilltap [command] [arguments] [options]');
  out.push('       quilltap              start the server (the same as "quilltap start")');
  for (const group of groups) {
    const rows = [...root.children.values()]
      .filter((n) => n.entry.group === group.id && !n.entry.hidden)
      .map((n) => [n.path[0], n.entry.summary]);
    if (rows.length === 0) continue;
    out.push('');
    out.push(`${group.title}:`);
    out.push(columns(rows));
  }
  out.push('');
  out.push('Global options (anywhere on the line, under every command):');
  out.push(globalOptionsBlock());
  out.push('');
  out.push(wrap(
    'A command\'s own flags go after its command words; -i/--instance, -d/--data-dir, --passphrase-file, -p/--port ' +
    'and the other global options go anywhere. A mistake in the command line (an unknown command or flag, a flag ' +
    'before its command, a bad value) exits with status 2.',
  ));
  out.push('');
  out.push('Exit codes:');
  out.push(columns(EXIT_TABLE.map((row) => [String(row.exit), row.meaning])));
  out.push('');
  out.push(wrap(
    'With --json, stdout carries one envelope: { ok, command, instance, data, page, warnings } on success, ' +
    '{ ok: false, error: { code, message, hint } } on failure. Lists stop at 50 rows unless --limit or --all says ' +
    'otherwise; "page" says whether more exist.',
  ));
  out.push('');
  out.push(wrap(
    'Every command is read, write or destructive (see its help). A destructive command needs --write (or -y, ' +
    '--yes): without it, it shows what it would change and changes nothing, asking "Apply?" on a terminal and ' +
    'otherwise exiting 2 (WRITE_REQUIRED); --dry-run shows the same and exits 0. --read-only, or ' +
    'QUILLTAP_READONLY=1, refuses every write, files included.',
  ));
  out.push('');
  out.push('Data directory defaults:');
  out.push('  macOS:    ~/Library/Application Support/Quilltap');
  out.push('  Linux:    ~/.quilltap');
  out.push('  Windows:  %APPDATA%\\Quilltap');
  out.push('');
  out.push('Examples:');
  for (const ex of [
    'quilltap                                  # start on port 3000',
    'quilltap start -p 8080 --instance Sandbox # start Sandbox on port 8080',
    'quilltap db schema --instance Sandbox',
    'quilltap help stores ls                   # help for one command',
  ]) out.push(`  ${ex}`);
  out.push('');
  out.push('Run "quilltap help <command>" or "quilltap <command> --help" for a command\'s help.');
  out.push('More info: https://quilltap.ai');
  return out.join('\n');
}

/** The help for the command at `words` (the top-level help for none). */
function renderHelp(words) {
  if (!words || words.length === 0) return topHelp();
  const node = nodeFor(words);
  if (!node) return null;
  const e = node.entry;
  const label = `quilltap ${node.path.join(' ')}`;
  const out = [];

  const grammar = e.grammar ? e.grammar.split('\n') : [''];
  const hasChildren = node.children && node.children.size > 0;
  grammar.forEach((g, i) => {
    const line = `${label}${hasChildren && !e.handler ? ' <command>' : ''}${g ? ` ${g}` : ''}`;
    out.push(i === 0 ? `Usage: ${line}` : `       ${line}`);
  });
  if (hasChildren && e.handler) out.push(`       ${label} <command> ...`);
  out.push('');
  out.push(wrap(`${e.summary}.`));
  if (e.details) {
    out.push('');
    out.push(wrap(e.details));
  }
  if (e.aliases && e.aliases.length) {
    out.push('');
    out.push(`Also spelled: ${e.aliases.map((a) => `quilltap ${[...node.path.slice(0, -1), a].join(' ')}`).join(', ')}`);
  }
  if (hasChildren) {
    out.push('');
    out.push('Commands:');
    out.push(columns([...node.children.values()]
      .filter((c) => !c.entry.hidden)
      .map((c) => [commandCell(c), c.entry.summary])));
  }
  const args = (e.args || []).filter((a) => !a.hidden);
  if (args.length) {
    out.push('');
    out.push('Arguments:');
    out.push(columns(args.map((a) => [`${a.required ? `<${a.name}>` : `[${a.name}]`}${a.variadic ? ' ...' : ''}`, a.summary])));
  }
  const visible = (e.flags || []).filter((f) => !f.hidden);
  if (visible.length) {
    out.push('');
    out.push('Options:');
    out.push(columns(visible.map((f) => [flagLabel(f), f.summary])));
  }
  out.push('');
  out.push(wrap('Global options: -i/--instance <name>, -d/--data-dir <path>, --passphrase-file <path>, -p/--port <n>, --server-url <url>, --json, -q/--quiet, --full, --blobs base64|hex, --no-color, --read-only, --no-input, -h/--help (see "quilltap --help").'));
  if (e.handler) {
    out.push('');
    out.push(`Effect: ${effectLine(e)} Server: ${SERVER_WORDS[e.needsServer] || e.needsServer}.`);
  }
  if (e.examples && e.examples.length) {
    out.push('');
    out.push('Examples:');
    for (const ex of e.examples) out.push(`  ${ex}`);
  }
  return out.join('\n');
}

/**
 * `{ version, globalFlags, exitCodes, commands, schemas }`: the catalogue
 * without its handlers, and the output schemas its entries name.
 */
function describeCatalogue() {
  const { entries } = loadCatalogue();
  // `key` is the parser's; `complete` (what a value completes to) is the
  // completion scripts' (lib/cli/completion.js). Neither is part of the list.
  const strip = (f) => {
    const { key, complete, ...rest } = f;
    void key;
    void complete;
    return rest;
  };
  return {
    version: version(),
    globalFlags: GLOBAL_FLAGS.filter((f) => !f.hidden).map(strip),
    exitCodes: EXIT_TABLE.map((row) => ({ exit: row.exit, meaning: row.meaning, codes: [...row.codes] })),
    commands: entries
      .filter((e) => !e.hidden)
      .map((e) => {
        const { handler, ...rest } = e;
        return {
          ...rest,
          runnable: Boolean(handler),
          args: (e.args || []).map(strip),
          flags: (e.flags || []).filter((f) => !f.hidden).map(strip),
        };
      }),
    schemas: require('./catalogue/schemas').loadSchemas(),
  };
}

function commandsText() {
  const { entries } = loadCatalogue();
  const rows = entries
    .filter((e) => !e.hidden && e.handler)
    .map((e) => [`quilltap ${e.name}`, e.summary]);
  return columns(rows);
}

// ---------- the two commands ----------

/** `quilltap help [command ...]`. Under --json, `data` is `{ text }`. */
async function help(input, ctx) {
  const text = renderHelp(input.args);
  if (text === null) {
    const { CliUsageError } = require('./errors');
    throw new CliUsageError('UNKNOWN_COMMAND', `No command "${input.args.join(' ')}". Run "quilltap commands" for the list.`);
  }
  if (!ctx.out.json) ctx.out.line(text);
  return { text };
}

/** `quilltap commands [--json]`: `data` is the catalogue (`describeCatalogue`). */
async function commands(input, ctx) {
  if (ctx.out.json) return describeCatalogue();
  ctx.out.line(commandsText());
  return undefined;
}

module.exports = {
  renderHelp,
  describeCatalogue,
  version,
  handlers: { help, commands },
};
