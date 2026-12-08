/**
 * Guard test: the shell-completion templates and the top-level `--help` must
 * stay in sync with the command catalogue (lib/cli/catalogue/), which lists
 * every command the CLI runs.
 *
 * This is the check that was missing when the docs/completions drifted behind
 * the CLI (e.g. the `maintenance` subcommand shipped without ever being added
 * to any completion script or to `quilltap --help`). If you add a top-level
 * command to the catalogue, this test fails until you also teach the three
 * completion templates about it. (Help is generated from the catalogue.)
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { loadCatalogue } = require('../cli/catalogue');
const { renderHelp } = require('../cli/help');

const COMPLETION_DIR = path.join(__dirname, '..', 'completion');
const { root, entries } = loadCatalogue();

/** Every top-level command word. */
const SUBCOMMANDS = [...root.children.keys()].filter((w) => !root.children.get(w).entry.hidden);

/** The long flags of a top-level command and every command below it. */
function flagsUnder(word) {
  const flags = new Set();
  for (const e of entries) {
    if (e.name !== word && !e.name.startsWith(`${word} `)) continue;
    for (const f of e.flags) if (!f.hidden) flags.add(`--${f.name}`);
  }
  return [...flags].sort();
}

describe('CLI subcommand surface stays documented', () => {
  it('reads a non-trivial command set from the catalogue', () => {
    expect(SUBCOMMANDS).toContain('db');
    expect(SUBCOMMANDS).toContain('maintenance');
    expect(SUBCOMMANDS.length).toBeGreaterThanOrEqual(10);
  });

  it.each(['bash', 'zsh', 'fish'])(
    '%s completion template lists every top-level subcommand',
    (shell) => {
      const tpl = fs.readFileSync(path.join(COMPLETION_DIR, `${shell}.template`), 'utf8');
      const missing = SUBCOMMANDS.filter((sub) => !tpl.includes(sub));
      expect(missing).toEqual([]);
    }
  );

  it('top-level --help lists every subcommand', () => {
    const help = renderHelp([]);
    const missing = SUBCOMMANDS.filter((sub) => !help.includes(sub));
    expect(missing).toEqual([]);
  });
});

/**
 * A bare substring match is too weak: a subcommand named only in a shared
 * `case` list still tab-completes its own flags as nothing. These check that
 * each shell actually has a per-subcommand completion arm — the gap that let
 * `file-verify` (all three shells) and `recall-replay` (fish) ship with the
 * verb completing but none of its flags.
 */
describe('every subcommand has its own completion arm', () => {
  function template(shell) {
    return fs.readFileSync(path.join(COMPLETION_DIR, `${shell}.template`), 'utf8');
  }

  it('bash has a case arm per subcommand', () => {
    const tpl = template('bash');
    const missing = SUBCOMMANDS.filter((sub) => !new RegExp(`^\\s*${sub}\\)\\s*$`, 'm').test(tpl));
    expect(missing).toEqual([]);
  });

  it('zsh dispatches every subcommand from _quilltap_subcommand', () => {
    const tpl = template('zsh');
    const body = tpl.match(/_quilltap_subcommand\(\) \{([\s\S]*?)\n\}/);
    expect(body).toBeTruthy();
    const missing = SUBCOMMANDS.filter((sub) => !new RegExp(`^\\s*${sub}\\)\\s*$`, 'm').test(body[1]));
    expect(missing).toEqual([]);
  });

  it('fish offers every subcommand at top level and completes inside it', () => {
    const tpl = template('fish');
    const notOffered = SUBCOMMANDS.filter((sub) => !tpl.includes(`-a '${sub}'`));
    expect(notOffered).toEqual([]);
    const noFlags = SUBCOMMANDS.filter((sub) => !tpl.includes(`__quilltap_using_subcommand ${sub}'`));
    expect(noFlags).toEqual([]);
  });
});

/**
 * The arm-per-subcommand check above is still too coarse: `docs docker-mounts`
 * had its own arm in all three shells while `--format`, its only flag, was
 * offered by none of them. The catalogue is the contract the user reads (help
 * is generated from it), so whatever flag it lists under a command, the three
 * templates must offer.
 */

/**
 * `--max` is a prefix of `--max-nodes`, so a plain substring test passes for a
 * flag that is not actually there. Require the match to end at a non-flag
 * character.
 */
function mentionsFlag(haystack, flag) {
  return new RegExp(`${flag}(?![a-z0-9-])`).test(haystack);
}

describe('completions offer every flag the catalogue lists', () => {
  const cases = SUBCOMMANDS.flatMap((sub) => ['bash', 'zsh', 'fish'].map((shell) => [sub, shell]));

  it.each(cases)('%s: %s template offers every flag', (sub, shell) => {
    const tpl = fs.readFileSync(path.join(COMPLETION_DIR, `${shell}.template`), 'utf8');
    // fish spells the flag `-l 'name'`, already an exact quoted token.
    const present = (flag) =>
      shell === 'fish' ? tpl.includes(`-l '${flag.slice(2)}'`) : mentionsFlag(tpl, flag);
    const missing = flagsUnder(sub).filter((flag) => !present(flag));
    expect(missing).toEqual([]);
  });
});

/**
 * bash cannot infer which flags swallow the next word, so it carries explicit
 * `vf_*` lists. A valued flag missing from its list makes the flag's value look
 * like the subcommand's verb — the bug 101 failure mode. zsh and fish take the
 * value from the flag's own spec, so only bash needs guarding.
 */
describe('bash knows which stores (docs) flags take a value', () => {
  it('lists every valued stores flag in vf_docs', () => {
    const tpl = fs.readFileSync(path.join(COMPLETION_DIR, 'bash.template'), 'utf8');
    // The scanner reads `$vf_global$vf_docs`, so a flag in either list counts.
    const vfGlobal = tpl.match(/local vf_global="([^"]*)"/);
    const vfDocs = tpl.match(/local vf_docs="([^"]*)"/);
    expect(vfGlobal).toBeTruthy();
    expect(vfDocs).toBeTruthy();
    const scanned = new Set(`${vfGlobal[1]} ${vfDocs[1]}`.trim().split(/\s+/));
    // A docs flag the catalogue gives a value is by definition valued.
    const valued = [...new Set(entries
      .filter((e) => e.name.startsWith('stores '))
      .flatMap((e) => e.flags.filter((f) => f.type !== 'boolean' && !f.hidden).map((f) => `--${f.name}`)))];
    expect(valued.length).toBeGreaterThan(5);
    const missing = valued.filter((flag) => !scanned.has(flag));
    expect(missing).toEqual([]);
  });
});
