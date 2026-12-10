'use strict';

/**
 * The shell completion scripts, generated from the command catalogue.
 *
 * The templates in `lib/completion/` are plumbing: how each shell reads the
 * line, which flags swallow the next word, and the live lookups that need the
 * addressed instance at completion time (`instances list --names-only`,
 * `docs list --names-only`). Every command word, flag, alias and value list
 * comes from the catalogue (`lib/cli/catalogue/`) and `GLOBAL_FLAGS`, and is
 * written into the template where it holds a marker line (`#@QUILLTAP:<name>@`)
 * when `quilltap completion <shell>` runs. Nothing generated is committed.
 *
 * What is offered:
 *
 * - the words of every command that is not hidden, with its permanent
 *   aliases (`docs` for `stores`, `dir` for `stores ls`); hidden commands and
 *   the old spellings are never offered, but a line already typed with one
 *   still completes as its target does;
 * - at a command, its own flags that are not hidden (the class flags
 *   `--write`/`-y`/`--yes`, `--dry-run`, `--limit`/`--offset`/`--all`
 *   included, as the catalogue adds them), and the global flags that are not
 *   hidden anywhere (the hidden `--passphrase` is still read as taking a
 *   value);
 *   a command's flags are never offered before its command words, since the
 *   parser refuses them there (`FLAG_POSITION`);
 * - a value after a flag, and an argument, by the item's `complete` hint (or
 *   an enum flag's `values`): files, directories, store names, instance
 *   names, the command words (`help`), or a word list; nothing for free text.
 *
 * Which flags take a value is known per command for the line scanner. Before
 * the command words are complete, a token takes a value when the command or
 * any command below it declares it valued (as the parser looks a misplaced
 * flag up), so `quilltap stores --limit 5 <TAB>` still offers the verbs.
 */

const fs = require('fs');
const path = require('path');
const { loadCatalogue } = require('./catalogue');
const { GLOBAL_FLAGS } = require('./args');

const SHELLS = Object.freeze(['bash', 'zsh', 'fish']);
const TEMPLATE_DIR = path.join(__dirname, '..', 'completion');
const KINDS = new Set(['file', 'dir', 'store', 'instance', 'command']);

// ---------- the model ----------

/**
 * What a flag's or an argument's value completes to:
 * `{ kind: 'none' | 'file' | 'dir' | 'store' | 'instance' | 'command' | 'words', values, comma }`.
 * Null for a boolean flag (it takes no value).
 */
function valueOf(item, where) {
  if (item.type === 'boolean') return null;
  const c = item.complete;
  if (c === undefined) {
    if (item.type === 'enum') return { kind: 'words', values: [...item.values], comma: false };
    return { kind: 'none' };
  }
  if (typeof c === 'string') {
    if (!KINDS.has(c)) throw new Error(`completion: ${where} has an unknown complete kind "${c}"`);
    return { kind: c };
  }
  if (Array.isArray(c)) return { kind: 'words', values: [...c], comma: false };
  if (c && Array.isArray(c.values)) return { kind: 'words', values: [...c.values], comma: Boolean(c.comma) };
  throw new Error(`completion: ${where} has a complete hint that is not a kind, a list or { values }`);
}

/** Every spelling of a flag: `--name`, `-s`, then its long aliases. */
function spellingsOf(flag) {
  return [`--${flag.name}`, ...(flag.short ? [`-${flag.short}`] : []), ...(flag.aliases || []).map((a) => `--${a}`)];
}

function flagModel(flag, where) {
  return {
    name: flag.name,
    spellings: spellingsOf(flag),
    hidden: Boolean(flag.hidden),
    value: valueOf(flag, `${where} --${flag.name}`),
    summary: flag.summary || '',
  };
}

/**
 * The tree the scripts are written from. Each node:
 * `{ key, id, words, hidden, summary, flags, args, children }` where `key` is
 * the full path ('stores ls'; '' at the top), `words` its name then its
 * permanent aliases, `flags` its own flags, `args` `[{ name, variadic,
 * required, value }]`, and `children` every node below it, hidden ones too.
 */
function buildModel(catalogue = loadCatalogue()) {
  const ids = new Set();
  const toNode = (treeNode, key) => {
    const entry = treeNode.entry || {};
    const id = key === '' ? 'root' : key.replace(/[^A-Za-z0-9]+/g, '_');
    if (ids.has(id)) throw new Error(`completion: two commands share the function name ${id}`);
    ids.add(id);
    const children = treeNode.children
      ? [...treeNode.children.entries()].map(([word, child]) => toNode(child, key ? `${key} ${word}` : word))
      : [];
    return {
      key,
      id,
      words: key === '' ? [] : [key.split(' ').pop(), ...(entry.aliases || [])],
      hidden: Boolean(entry.hidden),
      summary: entry.summary || '',
      // The top of the tree is `start` (bare `quilltap` runs it), but its
      // flags are offered only under `start` itself.
      flags: (entry.flags || []).map((f) => flagModel(f, `"${key || 'quilltap'}"`)),
      args: key === '' ? [] : (entry.args || []).map((a) => ({
        name: a.name,
        variadic: Boolean(a.variadic),
        required: Boolean(a.required),
        value: valueOf(a, `"${key}" <${a.name}>`),
      })),
      children,
    };
  };
  const root = toNode(catalogue.root, '');
  const nodes = [];
  const walk = (n) => {
    nodes.push(n);
    n.children.forEach(walk);
  };
  walk(root);
  const globals = GLOBAL_FLAGS.map((f) => flagModel(f, 'global'));
  return { root, nodes, globals };
}

/** The visible children of a node. */
function shownChildren(node) {
  return node.children.filter((c) => !c.hidden);
}

/** The words offered at a node: each visible child's name and aliases. */
function shownWords(node) {
  return shownChildren(node).flatMap((c) => c.words);
}

/** The flag spellings offered at a node: its own visible flags. */
function shownFlags(node) {
  return node.flags.filter((f) => !f.hidden).flatMap((f) => f.spellings);
}

/**
 * The valued flag tokens the scanner knows at a node, `Map<token, value>`:
 * the node's own flags, hidden ones too, then (below the top) those of every
 * command under it, the first declaration winning as in the parser. Global
 * flags are not in it; each script checks those first.
 */
function scanFlags(node) {
  const seen = new Map();
  const add = (n) => {
    for (const f of n.flags) {
      for (const s of f.spellings) if (!seen.has(s)) seen.set(s, f.value);
    }
  };
  add(node);
  if (node.key !== '') {
    const walk = (n) => {
      for (const c of n.children) {
        add(c);
        walk(c);
      }
    };
    walk(node);
  }
  const valued = new Map();
  for (const [s, v] of seen) if (v) valued.set(s, v);
  return valued;
}

/** One line of a summary, for a description column. */
function brief(text, max = 72) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  // The first sentence: cut at the first '. ' or '; ' outside parentheses.
  let depth = 0;
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (s[i] === '.' || s[i] === ';') && s[i + 1] === ' ') {
      s = s.slice(0, i);
      break;
    }
  }
  s = s.replace(/\.$/, '');
  if (s.length > max) s = `${s.slice(0, s.lastIndexOf(' ', max - 1))}…`;
  return s;
}

/** A shell word in single quotes (bash and zsh). */
function sq(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

/** A word in double quotes, for a `case` pattern; keys hold letters, digits, '-' and spaces. */
function dq(text) {
  return `"${text}"`;
}

/** The kind of a value as the bash and zsh plumbing read it from `_qt_r`. */
function kindWord(value) {
  if (!value) return '';
  if (value.kind === 'none') return '-';
  if (value.kind === 'words') return `${value.comma ? ',' : '='}${value.values.join(' ')}`;
  return value.kind;
}

// ---------- shared by bash and zsh: the tree as case statements ----------

/** `_quilltap_child <node> <word>`: the child a word names (hidden ones too), into `_qt_r`. */
function posixChild(model) {
  const lines = ['_quilltap_child() {', '  case "$1|$2" in'];
  for (const n of model.nodes) {
    for (const c of n.children) {
      lines.push(`    ${c.words.map((w) => dq(`${n.key}|${w}`)).join('|')}) _qt_r=${dq(c.key)} ;;`);
    }
  }
  lines.push('    *) _qt_r=""; return 1 ;;', '  esac', '}');
  return lines;
}

/** `_quilltap_children <node>`: the words offered below a node, into `_qt_r`. */
function posixChildren(model) {
  const lines = ['_quilltap_children() {', '  case "$1" in'];
  for (const n of model.nodes) {
    const words = shownWords(n);
    if (words.length) lines.push(`    ${dq(n.key)}) _qt_r=${dq(words.join(' '))} ;;`);
  }
  lines.push('    *) _qt_r="" ;;', '  esac', '}');
  return lines;
}

/**
 * `_quilltap_flag <node> <token>`: whether the token takes a value there, and
 * what the value completes to, into `_qt_r` (see `kindWord`). Global flags
 * first, as the parser reads them.
 */
function posixFlag(model) {
  const lines = ['_quilltap_flag() {', '  _qt_r=""', '  case "$2" in'];
  const groups = new Map();
  for (const g of model.globals) {
    const k = kindWord(g.value);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(...g.spellings);
  }
  for (const [k, tokens] of groups) {
    lines.push(k
      ? `    ${tokens.join('|')}) _qt_r=${sq(k)}; return 0 ;;`
      : `    ${tokens.join('|')}) return 1 ;;`);
  }
  lines.push('  esac', '  case "$1" in');
  for (const n of model.nodes) {
    const valued = scanFlags(n);
    if (!valued.size) continue;
    const byKind = new Map();
    for (const [token, v] of valued) {
      const k = kindWord(v);
      if (!byKind.has(k)) byKind.set(k, []);
      byKind.get(k).push(token);
    }
    lines.push(`    ${dq(n.key)})`, '      case "$2" in');
    for (const [k, tokens] of byKind) lines.push(`        ${tokens.join('|')}) _qt_r=${sq(k)} ;;`);
    lines.push('        *) return 1 ;;', '      esac', '      ;;');
  }
  lines.push('    *) return 1 ;;', '  esac', '}');
  return lines;
}

/** `_quilltap_arg <node> <n>`: what the n-th argument completes to, into `_qt_r`; 1 when nothing. */
function posixArg(model) {
  const lines = ['_quilltap_arg() {', '  case "$1|$2" in'];
  for (const n of model.nodes) {
    if (n.children.some((c) => !c.hidden) || !n.args.some((a) => a.value.kind !== 'none')) continue;
    n.args.forEach((a, i) => {
      const k = kindWord(a.value);
      if (a.variadic) lines.push(`    ${dq(`${n.key}|`)}*) _qt_r=${sq(k)} ;;`);
      else lines.push(`    ${dq(`${n.key}|${i + 1}`)}) _qt_r=${sq(k)} ;;`);
    });
  }
  lines.push('    *) _qt_r=""; return 1 ;;', '  esac', '}');
  return lines;
}

// ---------- bash ----------

function renderBash(model) {
  const lines = [
    '# Generated from the command catalogue (lib/cli/completion.js).',
    ...posixChild(model),
    '',
    ...posixChildren(model),
    '',
    '# The flags offered at a command (its own; the global ones are added).',
    '_quilltap_opts() {',
    '  case "$1" in',
  ];
  for (const n of model.nodes) {
    const flags = shownFlags(n);
    if (n.key !== '' && flags.length) lines.push(`    ${dq(n.key)}) _qt_r=${dq(flags.join(' '))} ;;`);
  }
  lines.push(
    '    *) _qt_r="" ;;',
    '  esac',
    '}',
    '',
    `_quilltap_global_opts=${dq(model.globals.filter((g) => !g.hidden).flatMap((g) => g.spellings).join(' '))}`,
    '',
    ...posixFlag(model),
    '',
    ...posixArg(model),
  );
  return { '#@QUILLTAP:data@': lines.join('\n') };
}

// ---------- zsh ----------

/** A description inside `[...]` of an _arguments spec. */
function zshDesc(text) {
  return brief(text).replace(/\\/g, '\\\\').replace(/([[\]])/g, '\\$1').replace(/: /g, ' - ').replace(/:/g, ' ');
}

/** A message (the text after the first colon) of an _arguments spec. */
function zshMessage(text) {
  return String(text).replace(/[:[\]\\]/g, ' ');
}

function zshAction(value) {
  switch (value.kind) {
    case 'file': return '_files';
    case 'dir': return '_directories';
    case 'store': return '_quilltap_mount_names';
    case 'instance': return '_quilltap_instance_names';
    case 'command': return '_quilltap_help_words';
    case 'words':
      return value.comma ? `_sequence compadd - ${value.values.join(' ')}` : `(${value.values.join(' ')})`;
    default:
      return ' ';
  }
}

/** The _arguments specs of a flag, one per spelling, each excluding the others. */
function zshFlagSpecs(flag) {
  const excl = flag.spellings.length > 1 ? `(${flag.spellings.join(' ')})` : '';
  const tail = flag.value ? `:${zshMessage(flag.name)}:${zshAction(flag.value)}` : '';
  return flag.spellings.map((s) => sq(`${excl}${s}[${zshDesc(flag.summary)}]${tail}`));
}

/**
 * A global flag's zsh specs. A hidden one (`--passphrase`) is written with a
 * leading `!`: `_arguments` still knows it takes a value when it is on the
 * line, and never offers it.
 */
function zshGlobalSpecs(flag) {
  if (!flag.hidden) return zshFlagSpecs(flag);
  const tail = flag.value ? `:${zshMessage(flag.name)}:${zshAction(flag.value)}` : '';
  return flag.spellings.map((s) => sq(`!${s}${tail}`));
}

function zshDescribeItem(node) {
  return node.words.map((w) => sq(`${w.replace(/:/g, '\\:')}:${brief(node.summary)}`));
}

function zshDispatch(node, wordsVar, indent) {
  const out = [`${indent}case "${wordsVar}" in`];
  for (const c of node.children) out.push(`${indent}  ${c.words.join('|')}) _quilltap_n_${c.id} ;;`);
  out.push(`${indent}esac`);
  return out;
}

function zshNode(node) {
  const flags = node.flags.filter((f) => !f.hidden).flatMap(zshFlagSpecs);
  const opts = flags.length ? ['  opts=(', ...flags.map((f) => `    ${f}`), '  )'] : [];
  if (node.children.length) {
    const label = sq(`${node.key} command`);
    return [
      `_quilltap_n_${node.id}() {`,
      '  local curcontext="$curcontext" state line',
      '  typeset -A opt_args',
      '  local -a cmds opts',
      '  cmds=(',
      ...shownChildren(node).flatMap(zshDescribeItem).map((s) => `    ${s}`),
      '  )',
      ...opts,
      '  _arguments -C "${global_options[@]}" "${opts[@]}" \\',
      "    '(-)1: :->cmd' \\",
      "    '(-)*::arg:->rest'",
      '  case "$state" in',
      `    cmd) _describe -t commands ${label} cmds ;;`,
      '    rest)',
      ...zshDispatch(node, '$words[1]', '      '),
      '      ;;',
      '  esac',
      '}',
    ];
  }
  const positional = node.args.map((a, i) => {
    const pos = a.variadic ? '*' : String(i + 1);
    const sep = a.variadic || a.required ? ':' : '::';
    return `    ${sq(`${pos}${sep}${zshMessage(a.name)}:${zshAction(a.value)}`)}`;
  });
  return [
    `_quilltap_n_${node.id}() {`,
    '  local -a opts',
    ...opts,
    `  _arguments "\${global_options[@]}" "\${opts[@]}"${positional.length ? ' \\' : ''}`,
    ...positional.map((p, i) => (i < positional.length - 1 ? `${p} \\` : p)),
    '}',
  ];
}

function renderZsh(model) {
  const { root } = model;
  const nodes = [
    '# Generated from the command catalogue (lib/cli/completion.js).',
    '_quilltap_subcommand() {',
    ...zshDispatch(root, '$words[1]', '  '),
    '}',
  ];
  for (const n of model.nodes) if (n !== root) nodes.push('', ...zshNode(n));
  nodes.push('', ...posixChild(model), '', ...posixChildren(model));
  return {
    '#@QUILLTAP:global-options@': model.globals.flatMap(zshGlobalSpecs).map((s) => `    ${s}`).join('\n'),
    '#@QUILLTAP:subcommands@': shownChildren(root).flatMap(zshDescribeItem).map((s) => `    ${s}`).join('\n'),
    '#@QUILLTAP:nodes@': nodes.join('\n'),
  };
}

// ---------- fish ----------

/** A word in fish single quotes. */
function fq(text) {
  return `'${String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** The `complete` options that take and complete a flag's value. */
function fishValueOpts(value) {
  switch (value.kind) {
    case 'file': return '-r -F';
    case 'dir': return "-x -a '(__fish_complete_directories)'";
    case 'store': return "-x -a '(__quilltap_mount_names)'";
    case 'instance': return "-x -a '(__quilltap_instance_names)'";
    case 'command': return "-x -a '(__quilltap_help_words)'";
    case 'words': return `-x -a ${fq(value.values.join(' '))}`;
    default: return '-x';
  }
}

/** The `complete` options that complete an argument. */
function fishArgOpts(value) {
  switch (value.kind) {
    case 'file': return '-F';
    case 'dir': return "-f -a '(__fish_complete_directories)'";
    case 'store': return "-f -a '(__quilltap_mount_names)'";
    case 'instance': return "-f -a '(__quilltap_instance_names)'";
    case 'command': return "-f -a '(__quilltap_help_words)'";
    case 'words': return `-f -a ${fq(value.values.join(' '))}`;
    default: return '-f';
  }
}

/** One `complete` line per long spelling; the short one rides on the first. */
function fishFlagLines(flag, condition) {
  const cond = condition ? ` -n ${fq(condition)}` : '';
  const longs = flag.spellings.filter((s) => s.startsWith('--'));
  const short = flag.spellings.find((s) => /^-[^-]$/.test(s));
  const tail = `${flag.value ? ` ${fishValueOpts(flag.value)}` : ''} -d ${fq(brief(flag.summary))}`;
  return longs.map((l, i) => `complete -c quilltap${cond} -l ${l.slice(2)}${i === 0 && short ? ` -s ${short.slice(1)}` : ''}${tail}`);
}

function renderFish(model) {
  const lines = ['# Generated from the command catalogue (lib/cli/completion.js).', '', 'function __quilltap_child', '  switch "$argv[1]|$argv[2]"'];
  for (const n of model.nodes) {
    for (const c of n.children) {
      lines.push(`    case ${c.words.map((w) => fq(`${n.key}|${w}`)).join(' ')}`, `      echo ${fq(c.key)}`);
    }
  }
  lines.push('  end', 'end', '', 'function __quilltap_children', '  switch "$argv[1]"');
  for (const n of model.nodes) {
    const words = shownWords(n);
    if (words.length) lines.push(`    case ${fq(n.key)}`, `      printf '%s\\n' ${words.map(fq).join(' ')}`);
  }
  lines.push('  end', 'end', '');

  // Which tokens take a value: the global ones first, as the parser reads them.
  const globalValued = model.globals.filter((g) => g.value).flatMap((g) => g.spellings);
  const globalBoolean = model.globals.filter((g) => !g.value).flatMap((g) => g.spellings);
  lines.push(
    'function __quilltap_valued',
    '  switch "|$argv[2]"',
    `    case ${globalValued.map((t) => fq(`|${t}`)).join(' ')}`,
    '      return 0',
    `    case ${globalBoolean.map((t) => fq(`|${t}`)).join(' ')}`,
    '      return 1',
    '  end',
    '  switch "$argv[1]|$argv[2]"',
  );
  const valuedPatterns = model.nodes.flatMap((n) => [...scanFlags(n).keys()].map((t) => fq(`${n.key}|${t}`)));
  for (let i = 0; i < valuedPatterns.length; i += 8) {
    lines.push(`    case ${valuedPatterns.slice(i, i + 8).join(' ')}`, '      return 0');
  }
  lines.push('  end', '  return 1', 'end', '');

  lines.push('# Global flags, anywhere on the line.');
  for (const g of model.globals.filter((x) => !x.hidden)) lines.push(...fishFlagLines(g, null));

  for (const n of model.nodes) {
    const at = `__quilltap_at ${dq(n.key)}`;
    const verb = `__quilltap_verb ${dq(n.key)}`;
    const block = [];
    for (const c of shownChildren(n)) {
      for (const w of c.words) block.push(`complete -c quilltap -n ${fq(verb)} -f -a ${fq(w)} -d ${fq(brief(c.summary))}`);
    }
    if (n.key !== '') {
      for (const f of n.flags.filter((x) => !x.hidden)) block.push(...fishFlagLines(f, at));
    }
    if (!n.children.some((c) => !c.hidden)) {
      n.args.forEach((a, i) => {
        if (a.value.kind === 'none') return;
        const cond = `__quilltap_arg ${dq(n.key)} ${i + 1}${a.variadic ? ' more' : ''}`;
        block.push(`complete -c quilltap -n ${fq(cond)} ${fishArgOpts(a.value)} -d ${fq(brief(a.name))}`);
      });
    }
    if (block.length) lines.push('', `# ${n.key ? `quilltap ${n.key}` : 'quilltap'}`, ...block);
  }
  return { '#@QUILLTAP:data@': lines.join('\n') };
}

// ---------- rendering ----------

const RENDERERS = { bash: renderBash, zsh: renderZsh, fish: renderFish };

/** The template of a shell, unfilled. */
function readTemplate(shell) {
  return fs.readFileSync(path.join(TEMPLATE_DIR, `${shell}.template`), 'utf-8');
}

/**
 * The completion script for `shell` ('bash' | 'zsh' | 'fish'): its template
 * with every marker line replaced by what the catalogue generates for it.
 */
function renderCompletion(shell, { template = readTemplate(shell), model = buildModel() } = {}) {
  const render = RENDERERS[shell];
  if (!render) throw new Error(`completion: no renderer for "${shell}"`);
  const parts = render(model);
  let script = template;
  for (const [marker, text] of Object.entries(parts)) {
    const pattern = new RegExp(`^[ \\t]*${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*$`, 'm');
    if (!pattern.test(script)) throw new Error(`completion: the ${shell} template has no ${marker} line`);
    script = script.replace(pattern, () => text);
  }
  const left = script.match(/#@QUILLTAP:[a-z-]+@/);
  if (left) throw new Error(`completion: the ${shell} template has an unknown marker ${left[0]}`);
  return script;
}

module.exports = {
  SHELLS,
  buildModel,
  renderCompletion,
  scanFlags,
  shownWords,
  shownFlags,
};
