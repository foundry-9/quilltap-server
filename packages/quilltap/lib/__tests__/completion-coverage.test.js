/**
 * Guard test: the shell completion scripts cover the command catalogue.
 *
 * The scripts are generated from the catalogue (lib/cli/completion.js), so
 * this checks the generator rather than hand-kept lists: every command that is
 * not hidden, every word that names it, every flag it shows and every global
 * flag appears in each generated script, at the command it belongs to; hidden
 * commands, old spellings and hidden flags are not offered; and the bash
 * scanner knows, at every command, which flag tokens take a value (the bug 101
 * failure mode: a flag's value read as the verb). The scanner is checked by
 * running the generated bash functions, not by reading them.
 *
 * completion-behavior.test.js drives whole lines through the bash script.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { loadCatalogue } = require('../cli/catalogue');
const { GLOBAL_FLAGS } = require('../cli/args');
const { renderHelp } = require('../cli/help');
const { SHELLS, buildModel, renderCompletion, scanFlags } = require('../cli/completion');

const { root, entries, aliases } = loadCatalogue();
const model = buildModel();
const SCRIPTS = Object.fromEntries(SHELLS.map((s) => [s, renderCompletion(s)]));

/** Every top-level command word that is not hidden. */
const SUBCOMMANDS = [...root.children.keys()].filter((w) => !root.children.get(w).entry.hidden);

/** The visible entries, with the key of the command above them. */
const VISIBLE = entries
  .filter((e) => !e.hidden && !e.name.split(' ').some((_, i, w) => {
    const above = entries.find((x) => x.name === w.slice(0, i + 1).join(' '));
    return above && above.hidden;
  }))
  .map((e) => ({ entry: e, parent: e.name.split(' ').slice(0, -1).join(' '), word: e.name.split(' ').pop() }));

const nodeByKey = new Map(model.nodes.map((n) => [n.key, n]));

/** The zsh top-level command list. */
const ZSH_SUBCOMMANDS = SCRIPTS.zsh.slice(SCRIPTS.zsh.indexOf('subcommands=('), SCRIPTS.zsh.indexOf('\n  )', SCRIPTS.zsh.indexOf('subcommands=(')));

/** The body of a shell function in a script (to its closing line). */
function fnBody(script, name, close = '}') {
  const start = script.indexOf(`\n${name}`);
  if (start === -1) return null;
  const end = script.indexOf(`\n${close}\n`, start + 1);
  return script.slice(start, end);
}

/** The value of one `"key") _qt_r="…"` arm of a bash function. */
function bashArm(script, fn, key) {
  const body = fnBody(script, `${fn}()`);
  const m = body.match(new RegExp(`^\\s*"${key}"\\) _qt_r="([^"]*)" ;;$`, 'm'));
  return m ? m[1].split(' ') : [];
}

/** The `_quilltap_n_<id>` function of a command in the zsh script. */
function zshFn(key) {
  return fnBody(SCRIPTS.zsh, `_quilltap_n_${nodeByKey.get(key).id}()`);
}

function fishLines(condition) {
  return SCRIPTS.fish.split('\n').filter((l) => l.includes(`-n '${condition}'`));
}

describe('the generated scripts', () => {
  it('reads a non-trivial command set from the catalogue', () => {
    expect(SUBCOMMANDS).toEqual(expect.arrayContaining(['db', 'maintenance', 'chats', 'status']));
    expect(VISIBLE.length).toBeGreaterThan(80);
  });

  it.each(SHELLS)('%s: every marker is filled', (shell) => {
    expect(SCRIPTS[shell]).not.toMatch(/#@QUILLTAP:/);
    expect(SCRIPTS[shell]).toContain('Generated from the command catalogue');
  });

  it('top-level --help lists every subcommand', () => {
    const help = renderHelp([]);
    expect(SUBCOMMANDS.filter((sub) => !help.includes(sub))).toEqual([]);
  });

  it('bash and zsh parse; fish too where it is installed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-completion-'));
    try {
      for (const shell of SHELLS) fs.writeFileSync(path.join(dir, shell), SCRIPTS[shell]);
      expect(() => execFileSync('bash', ['-n', path.join(dir, 'bash')], { stdio: 'pipe' })).not.toThrow();
      const has = (cmd) => {
        try {
          execFileSync(cmd, ['-c', cmd === 'fish' ? 'true' : ':'], { stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      };
      if (has('zsh')) expect(() => execFileSync('zsh', ['-n', path.join(dir, 'zsh')], { stdio: 'pipe' })).not.toThrow();
      if (has('fish')) expect(() => execFileSync('fish', ['--no-execute', path.join(dir, 'fish')], { stdio: 'pipe' })).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('every command is offered where it is named', () => {
  const cases = VISIBLE.flatMap((v) => [v.word, ...v.entry.aliases].map((w) => [v.entry.name, w, v.parent]));

  it.each(cases)('%s (as "%s")', (_name, word, parent) => {
    expect(bashArm(SCRIPTS.bash, '_quilltap_children', parent)).toContain(word);
    const zsh = parent === '' ? ZSH_SUBCOMMANDS : zshFn(parent);
    expect(zsh).toMatch(new RegExp(`^\\s*'${word}:`, 'm'));
    expect(fishLines(`__quilltap_verb "${parent}"`).some((l) => l.includes(` -a '${word}' `))).toBe(true);
  });

  it('every command, hidden ones too, is reachable by its words in bash, zsh and fish', () => {
    const missing = [];
    for (const n of model.nodes) {
      for (const c of n.children) {
        for (const w of c.words) {
          if (!SCRIPTS.bash.includes(`"${n.key}|${w}") _qt_r="${c.key}"`) && !SCRIPTS.bash.includes(`"${n.key}|${w}"|`) &&
            !SCRIPTS.bash.includes(`|"${n.key}|${w}"`)) missing.push(`bash ${c.key} ${w}`);
          if (!SCRIPTS.fish.includes(`'${n.key}|${w}'`)) missing.push(`fish ${c.key} ${w}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('never offers a hidden command or an old spelling', () => {
    const hidden = [...entries.filter((e) => e.hidden), ...aliases.values()];
    expect(hidden.length).toBeGreaterThan(5);
    for (const e of hidden) {
      const words = e.name.split(' ');
      const parent = words.slice(0, -1).join(' ');
      const word = words[words.length - 1];
      const shownByParent = VISIBLE.some((v) => v.parent === parent && [v.word, ...v.entry.aliases].includes(word));
      if (shownByParent) continue;
      expect(bashArm(SCRIPTS.bash, '_quilltap_children', parent)).not.toContain(word);
      expect(fishLines(`__quilltap_verb "${parent}"`).some((l) => l.includes(` -a '${word}' `))).toBe(false);
    }
    expect(bashArm(SCRIPTS.bash, '_quilltap_children', '')).not.toContain('sync');
    expect(ZSH_SUBCOMMANDS).not.toMatch(/^\s*'sync:/m);
  });
});

describe('every flag is offered at its command, and only there', () => {
  const cases = VISIBLE.flatMap((v) =>
    v.entry.flags.filter((f) => !f.hidden).map((f) => [v.entry.name, f]));

  it('has flags to check', () => {
    expect(cases.length).toBeGreaterThan(150);
  });

  it.each(cases)('%s --%s', (name, flag) => {
    const spellings = [`--${flag.name}`, ...(flag.short ? [`-${flag.short}`] : []), ...(flag.aliases || []).map((a) => `--${a}`)];
    const bash = bashArm(SCRIPTS.bash, '_quilltap_opts', name);
    const zsh = zshFn(name);
    const fish = fishLines(`__quilltap_at "${name}"`);
    for (const s of spellings) {
      expect(bash).toContain(s);
      expect(zsh).toMatch(new RegExp(`['\\)]${s}\\[`));
      expect(fish.some((l) => (s.startsWith('--') ? l.includes(` -l ${s.slice(2)} `) : l.includes(` -s ${s.slice(1)} `)))).toBe(true);
    }
  });

  it('offers no hidden flag', () => {
    const hidden = entries.flatMap((e) => e.flags.filter((f) => f.hidden).map((f) => [e.name, f.name]));
    expect(hidden.length).toBeGreaterThan(5);
    for (const [name, flag] of hidden) {
      const shown = (entries.find((e) => e.name === name).flags).some((f) => !f.hidden && f.name === flag);
      if (shown) continue;
      expect(bashArm(SCRIPTS.bash, '_quilltap_opts', name)).not.toContain(`--${flag}`);
      expect(zshFn(name) || '').not.toContain(`--${flag}[`);
      expect(fishLines(`__quilltap_at "${name}"`).some((l) => l.includes(` -l ${flag} `))).toBe(false);
    }
  });

  it('offers a command\'s flags nowhere above it (the parser refuses them there)', () => {
    expect(bashArm(SCRIPTS.bash, '_quilltap_opts', 'stores')).toEqual([]);
    expect(bashArm(SCRIPTS.bash, '_quilltap_opts', 'db')).toEqual([]);
    expect(zshFn('stores')).not.toContain('--mount[');
    expect(fishLines('__quilltap_at "stores"')).toEqual([]);
  });

  it('offers every global flag that is not hidden everywhere, and no hidden one', () => {
    const spellingsOf = (f) => [`--${f.name}`, ...(f.short ? [`-${f.short}`] : [])];
    const spellings = GLOBAL_FLAGS.filter((f) => !f.hidden).flatMap(spellingsOf);
    const hidden = GLOBAL_FLAGS.filter((f) => f.hidden).flatMap(spellingsOf);
    expect(hidden).toContain('--passphrase');
    const bashGlobals = SCRIPTS.bash.match(/^_quilltap_global_opts="([^"]*)"$/m)[1].split(' ');
    const zshGlobals = SCRIPTS.zsh.slice(SCRIPTS.zsh.indexOf('global_options=('), SCRIPTS.zsh.indexOf('subcommands=('));
    const fishGlobals = SCRIPTS.fish.split('\n').filter((l) => /^complete -c quilltap -l /.test(l));
    for (const s of spellings) {
      expect(bashGlobals).toContain(s);
      expect(zshGlobals).toMatch(new RegExp(`['\\)]${s}\\[`));
      expect(fishGlobals.some((l) => (s.startsWith('--') ? l.includes(` -l ${s.slice(2)} `) : l.includes(` -s ${s.slice(1)} `)))).toBe(true);
    }
    for (const s of hidden) {
      expect(bashGlobals).not.toContain(s);
      expect(zshGlobals).not.toMatch(new RegExp(`['\\)]${s}\\[`));
      // zsh still reads it as taking a value, without offering it.
      expect(zshGlobals).toMatch(new RegExp(`'!${s}:`));
      expect(fishGlobals.some((l) => l.includes(` -l ${s.slice(2)} `))).toBe(false);
    }
    // Every command's _arguments call takes them.
    for (const n of model.nodes) if (n.key) expect(zshFn(n.key)).toContain('"${global_options[@]}"');
  });
});

/**
 * bash cannot infer which flags swallow the next word, so the scanner asks
 * `_quilltap_flag <command> <token>`. Run it for every flag of every command
 * (hidden ones too) and every global flag, and compare with the catalogue.
 */
describe('the bash scanner knows which flags take a value', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-completion-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const checks = [];
  for (const n of model.nodes) {
    for (const [token, value] of scanFlags(n)) checks.push([n.key, token, value]);
    for (const f of n.flags) if (!f.value) for (const s of f.spellings) {
      if (!scanFlags(n).has(s)) checks.push([n.key, s, null]);
    }
    for (const g of model.globals) for (const s of g.spellings) checks.push([n.key, s, g.value]);
  }

  function run() {
    const file = path.join(dir, 'q.bash');
    fs.writeFileSync(file, SCRIPTS.bash);
    const lines = checks.map(([key, token]) =>
      `_qt_r=; if _quilltap_flag ${JSON.stringify(key)} ${JSON.stringify(token)}; then printf 'Y\\t%s\\n' "$_qt_r"; else printf 'N\\t\\n'; fi`);
    // The checks go in a file, not on the command line: Linux refuses one
    // argument longer than 128 KiB (E2BIG), and this list is longer.
    const runner = path.join(dir, 'checks.bash');
    fs.writeFileSync(runner, `source ${JSON.stringify(file)}\n${lines.join('\n')}\n`);
    const outText = execFileSync('bash', [runner], { encoding: 'utf8' });
    return outText.split('\n').slice(0, checks.length);
  }

  it('answers each command and token as the catalogue declares', () => {
    const answers = run();
    expect(answers).toHaveLength(checks.length);
    const wrong = [];
    checks.forEach(([key, token, value], i) => {
      const [yes, kind] = answers[i].split('\t');
      const expected = !value ? 'N' : 'Y';
      let expectedKind = '';
      if (value) {
        if (value.kind === 'none') expectedKind = '-';
        else if (value.kind === 'words') expectedKind = `${value.comma ? ',' : '='}${value.values.join(' ')}`;
        else expectedKind = value.kind;
      }
      if (yes !== expected || (value && kind !== expectedKind)) wrong.push(`${key || '(top)'} ${token}: ${answers[i]}`);
    });
    expect(wrong).toEqual([]);
  });

  it('knows every valued flag of the stores commands at `stores` (before the verb)', () => {
    const valued = [...new Set(entries
      .filter((e) => e.name.startsWith('stores '))
      .flatMap((e) => e.flags.filter((f) => f.type !== 'boolean').map((f) => `--${f.name}`)))];
    expect(valued.length).toBeGreaterThan(5);
    const known = scanFlags(nodeByKey.get('stores'));
    expect(valued.filter((t) => !known.has(t))).toEqual([]);
  });

  it('tells -o apart: start\'s --open takes no value, themes export\'s --output does', () => {
    expect(scanFlags(nodeByKey.get('start')).has('-o')).toBe(false);
    expect(scanFlags(nodeByKey.get('themes export')).get('-o')).toEqual({ kind: 'file' });
  });
});

describe('value lists match the code that checks them', () => {
  const hint = (name, flagOrArg) => {
    const e = entries.find((x) => x.name === name);
    const item = [...e.flags, ...e.args].find((x) => x.name === flagOrArg);
    return Array.isArray(item.complete) ? item.complete : item.complete.values;
  };

  it('plugins create <kind> offers the kit\'s plugin kinds', () => {
    expect(hint('plugins create', 'kind')).toEqual(require('../plugin-kit.generated.js').PLUGIN_KINDS);
  });

  it('jobs ls --status offers every job state', () => {
    expect(hint('jobs ls', 'status')).toEqual(['all', ...require('../jobs-commands').JOB_STATUSES]);
  });

  it('logs --level offers every level the command reads', () => {
    const { LEVELS } = require('../logs-commands');
    const levels = Array.isArray(LEVELS) ? LEVELS : Object.keys(LEVELS);
    expect([...entries.find((e) => e.name === 'logs').flags.find((f) => f.name === 'level').values].sort()).toEqual([...levels].sort());
  });
});
