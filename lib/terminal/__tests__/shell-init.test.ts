/**
 * Unit tests for the terminal shell bootstrap builders.
 *
 * The pure builders are the tested surface; `prepareShellInit` is exercised against a
 * throwaway temp dir to confirm argv/env wiring and artifact cleanup.
 */

import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import {
  buildBashInitScript,
  buildZshInitFiles,
  prepareShellInit,
  shellSingleQuote,
} from '../shell-init';

const CLI = '/repo/packages/quilltap/bin/quilltap.js';
const VER = '4.6.0-dev.108';
const DATA = '/Users/x/iCloud/Quilltap/Friday';

describe('shellSingleQuote', () => {
  it('leaves ordinary strings untouched', () => {
    expect(shellSingleQuote('/usr/local/quilltap.js')).toBe('/usr/local/quilltap.js');
    expect(shellSingleQuote('4.6.0-dev.108')).toBe('4.6.0-dev.108');
  });

  it("escapes single quotes as '\\''", () => {
    expect(shellSingleQuote("/a/o'brien/x")).toBe("/a/o'\\''brien/x");
  });
});

describe('buildBashInitScript', () => {
  const script = buildBashInitScript({ serverVersion: VER, cliScriptPath: CLI, dataDir: DATA });

  it("sources the user's ~/.bashrc first", () => {
    expect(script).toContain('[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc"');
  });

  it('pins QUILLTAP_DATA_DIR after sourcing user config (so the user rc cannot clobber it)', () => {
    const sourceIdx = script.indexOf('source "$HOME/.bashrc"');
    const exportLine = `export QUILLTAP_DATA_DIR='${DATA}'`;
    const exportIdx = script.indexOf(exportLine);
    expect(exportIdx).toBeGreaterThan(-1);
    expect(exportIdx).toBeGreaterThan(sourceIdx);
  });

  it('embeds the server version and CLI path for the runtime alias guard', () => {
    expect(script).toContain(`__qt_server_ver='${VER}'`);
    expect(script).toContain(`__qt_script='${CLI}'`);
    expect(script).toContain('command quilltap -v 2>/dev/null');
    expect(script).toContain(`alias quilltap='node "$__qt_script"'`);
  });

  it('offers both completion sources (repo CLI and on-PATH fallback)', () => {
    expect(script).toContain('node "$__qt_script" completion bash');
    expect(script).toContain('command quilltap completion bash');
  });

  it('sets a colored working-directory prompt before $', () => {
    // Runtime line: PS1='\[\e[1;34m\]\w\[\e[0m\] \$ '
    expect(script).toContain("PS1='\\[\\e[1;34m\\]\\w\\[\\e[0m\\] \\$ '");
  });

  it('embeds an empty path (no repo CLI) without breaking the guard', () => {
    const noCli = buildBashInitScript({ serverVersion: VER, cliScriptPath: '', dataDir: DATA });
    expect(noCli).toContain(`__qt_script=''`);
    // The alias line is static shell text; the runtime `[ -n "$__qt_script" ]` guard suppresses it.
    expect(noCli).toContain(`alias quilltap='node "$__qt_script"'`);
  });

  it('escapes a single quote in the CLI path', () => {
    const quirky = buildBashInitScript({ serverVersion: VER, cliScriptPath: "/o'brien/quilltap.js", dataDir: DATA });
    expect(quirky).toContain(`__qt_script='/o'\\''brien/quilltap.js'`);
  });
});

describe('buildZshInitFiles', () => {
  const { zshenv, zshrc } = buildZshInitFiles({ serverVersion: VER, cliScriptPath: CLI, dataDir: DATA });

  it('.zshenv sources the original .zshenv', () => {
    expect(zshenv).toContain('"${QT_ORIG_ZDOTDIR:-$HOME}/.zshenv"');
  });

  it('.zshrc restores ZDOTDIR then sources the original .zshrc', () => {
    expect(zshrc).toContain('export ZDOTDIR="${QT_ORIG_ZDOTDIR:-$HOME}"');
    expect(zshrc).toContain('source "$ZDOTDIR/.zshrc"');
  });

  it('.zshrc pins QUILLTAP_DATA_DIR after sourcing user config', () => {
    const sourceIdx = zshrc.indexOf('source "$ZDOTDIR/.zshrc"');
    const exportIdx = zshrc.indexOf(`export QUILLTAP_DATA_DIR='${DATA}'`);
    expect(exportIdx).toBeGreaterThan(-1);
    expect(exportIdx).toBeGreaterThan(sourceIdx);
  });

  it('.zshrc emits the conditional quilltap alias', () => {
    expect(zshrc).toContain(`__qt_server_ver='${VER}'`);
    expect(zshrc).toContain(`alias quilltap='node "$__qt_script"'`);
  });

  it('.zshrc carries no bash-only prompt or completions (alias-only scope)', () => {
    expect(zshrc).not.toContain('PS1=');
    expect(zshrc).not.toContain('completion bash');
  });

  it('.zshrc repoints HISTFILE after restoring ZDOTDIR and before the user config', () => {
    const restoreIdx = zshrc.indexOf('export ZDOTDIR=');
    const histIdx = zshrc.indexOf('HISTFILE="$ZDOTDIR/.zsh_history"');
    const sourceIdx = zshrc.indexOf('source "$ZDOTDIR/.zshrc"');
    expect(restoreIdx).toBeGreaterThan(-1);
    expect(histIdx).toBeGreaterThan(restoreIdx);
    expect(sourceIdx).toBeGreaterThan(histIdx);
  });
});

describe('zsh history file (run in a real shell)', () => {
  let root: string;
  let home: string;
  let zdotdir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'qt-shellhist-'));
    home = path.join(root, 'home');
    // Brackets and a space: the folder name must be compared literally, not as a pattern.
    zdotdir = path.join(root, 'zdot [dir] 1');
    mkdirSync(home);
    mkdirSync(zdotdir);
    const files = buildZshInitFiles({ serverVersion: VER, cliScriptPath: '', dataDir: root });
    writeFileSync(path.join(zdotdir, '.zshenv'), files.zshenv);
    writeFileSync(path.join(zdotdir, '.zshrc'), files.zshrc);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** The generated `.zshrc` is also valid bash, which every CI machine has. */
  function histfileAfterRc(env: Record<string, string>): string {
    return execFileSync(
      'bash',
      ['--noprofile', '--norc', '-c', 'source "$ZDOTDIR/.zshrc"; printf %s "${HISTFILE-<unset>}"'],
      {
        env: { PATH: process.env.PATH ?? '', HOME: home, ZDOTDIR: zdotdir, QT_ORIG_ZDOTDIR: '', ...env } as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
      }
    );
  }

  it('moves a HISTFILE out of the per-session folder', () => {
    expect(histfileAfterRc({ HISTFILE: `${zdotdir}/.zsh_history` })).toBe(`${home}/.zsh_history`);
  });

  it("uses the user's original ZDOTDIR when they have one", () => {
    const original = path.join(root, 'config');
    mkdirSync(original);
    expect(histfileAfterRc({ HISTFILE: `${zdotdir}/.zsh_history`, QT_ORIG_ZDOTDIR: original })).toBe(
      `${original}/.zsh_history`
    );
  });

  it('leaves a HISTFILE elsewhere, or none at all, alone', () => {
    expect(histfileAfterRc({ HISTFILE: '/elsewhere/history' })).toBe('/elsewhere/history');
    expect(histfileAfterRc({})).toBe('<unset>');
  });

  it("lets the user's .zshrc have the last word", () => {
    writeFileSync(path.join(home, '.zshrc'), 'HISTFILE="$HOME/my_history"\n');
    expect(histfileAfterRc({ HISTFILE: `${zdotdir}/.zsh_history` })).toBe(`${home}/my_history`);
  });

  it('survives a .zshrc that sets HISTFILE only when it is empty', () => {
    writeFileSync(path.join(home, '.zshrc'), ': "${HISTFILE:=$HOME/fallback}"\n');
    expect(histfileAfterRc({ HISTFILE: `${zdotdir}/.zsh_history` })).toBe(`${home}/.zsh_history`);
  });

  it("turns off Terminal.app's per-session history, whatever the user's .zshenv says", () => {
    writeFileSync(path.join(home, '.zshenv'), 'SHELL_SESSIONS_DISABLE=0\n');
    const out = execFileSync(
      'bash',
      ['--noprofile', '--norc', '-c', 'source "$ZDOTDIR/.zshenv"; printf %s "$SHELL_SESSIONS_DISABLE"'],
      {
        env: { PATH: process.env.PATH ?? '', HOME: home, ZDOTDIR: zdotdir, QT_ORIG_ZDOTDIR: '' } as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
      }
    );
    expect(out).toBe('1');
  });

  // Only macOS ships the /etc/zshrc that puts HISTFILE in ZDOTDIR.
  const itOnMac = process.platform === 'darwin' && existsSync('/bin/zsh') ? it : it.skip;

  itOnMac.each([
    ['plain', {}],
    ['started from Terminal.app', { TERM_PROGRAM: 'Apple_Terminal', TERM_SESSION_ID: 'test-session' }],
  ])('keeps history in the home folder under the real macOS zsh (%s)', (_label, extraEnv) => {
    const out = execFileSync(
      '/bin/zsh',
      ['-i', '-c', 'print -r -- "HIST=$HISTFILE"; print -r -- "SHARED=${SHELL_SESSION_HISTFILE_SHARED-none}"'],
      {
        env: {
          PATH: process.env.PATH ?? '',
          TERM: 'xterm-256color',
          HOME: home,
          ZDOTDIR: zdotdir,
          QT_ORIG_ZDOTDIR: '',
          ...extraEnv,
        } as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    );
    expect(out).toContain(`HIST=${home}/.zsh_history\n`);
    expect(out).toContain('SHARED=none');
    expect(existsSync(path.join(zdotdir, '.zsh_sessions'))).toBe(false);
  });
});

describe('prepareShellInit', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'qt-shellinit-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('bash → --rcfile pointing at a written file, removed by cleanup', () => {
    const r = prepareShellInit({ shell: '/bin/bash', sessionId: 'sess-1', dir, dataDir: DATA });
    expect(r.args[0]).toBe('--rcfile');
    const rcPath = r.args[1];
    expect(rcPath.endsWith('init-sess-1.bashrc')).toBe(true);
    expect(existsSync(rcPath)).toBe(true);
    expect(readFileSync(rcPath, 'utf-8')).toContain('PS1=');
    expect(r.envOverrides).toEqual({});

    r.cleanup?.();
    expect(existsSync(rcPath)).toBe(false);
  });

  it('matches the shell family case-insensitively', () => {
    const r = prepareShellInit({ shell: '/usr/local/bin/BASH', sessionId: 'sess-up', dir, dataDir: DATA });
    expect(r.args[0]).toBe('--rcfile');
  });

  it('zsh → ZDOTDIR env override with .zshenv/.zshrc, removed by cleanup', () => {
    const r = prepareShellInit({ shell: '/bin/zsh', sessionId: 'sess-2', dir, dataDir: DATA });
    expect(r.args).toEqual([]);
    const zdotdir = r.envOverrides.ZDOTDIR;
    expect(zdotdir).toBeTruthy();
    expect('QT_ORIG_ZDOTDIR' in r.envOverrides).toBe(true);
    expect(existsSync(path.join(zdotdir, '.zshenv'))).toBe(true);
    expect(existsSync(path.join(zdotdir, '.zshrc'))).toBe(true);

    r.cleanup?.();
    expect(existsSync(zdotdir)).toBe(false);
  });

  it('other shells → env var only, no args/cleanup/artifacts', () => {
    const r = prepareShellInit({ shell: '/usr/bin/fish', sessionId: 'sess-3', dir, dataDir: DATA });
    expect(r.args).toEqual([]);
    expect(r.envOverrides).toEqual({});
    expect(r.cleanup).toBeUndefined();
  });
});
