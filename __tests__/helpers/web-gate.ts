/**
 * Helpers for the self-tests of the Angular gates (5.0 port, spec 2 §5.8;
 * `__tests__/unit/web-gates/`). Each gate must be seen failing on a planted
 * violation: the rule is exercised in-process on source text, and the gate's
 * own entry point is run on a temporary folder that holds the violation, so
 * the exit status and the message a person would read are the things tested.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { REPO_ROOT } from './source-tree'

export interface GateRun {
  status: number | null
  output: string
}

/** Runs a gate script the way `npm run lint` does (`tsx <script> …`), from the repository root. */
export function runGate(script: string, args: readonly string[] = []): GateRun {
  const result = spawnSync(process.execPath, ['--import', 'tsx', path.join(REPO_ROOT, script), ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
  })
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` }
}

/**
 * Writes `files` (relative path → text) into a fresh temporary folder named
 * `app`, runs `body` with that folder's path, and removes it. The folder is
 * outside the repository, so no other suite's walk of the tree sees it.
 */
export function withPlantedFiles<T>(files: Record<string, string>, body: (root: string) => T): T {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-web-gate-'))
  const root = path.join(base, 'app')
  try {
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(root, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, text)
    }
    return body(root)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
}

/** A one-component Angular source file around `template`, with optional extra decorator properties. */
export function component(template: string, extra = ''): string {
  return [
    "import { Component } from '@angular/core'",
    '',
    '@Component({',
    "  selector: 'qt-planted',",
    ...(extra ? [`  ${extra}`] : []),
    `  template: \`${template}\`,`,
    '})',
    'export class Planted {}',
    '',
  ].join('\n')
}
