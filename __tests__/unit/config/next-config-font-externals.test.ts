/**
 * fontkit reads uploaded theme fonts (lib/themes/font-info.ts) and is a server
 * external, so Next's tracing does not follow its imports: it and every
 * package it needs at run time must be named in `outputFileTracingIncludes`,
 * or the standalone tarball and the Docker image ship without them while dev
 * keeps working. fontkit 3 changed that set (it added fflate and dropped
 * five packages), so the closure is read from the installed packages here
 * rather than written down twice.
 */

import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const nextConfig = require(path.join(REPO_ROOT, 'next.config.js'));

function manifestOf(name: string): { dependencies?: Record<string, string> } {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'node_modules', name, 'package.json'), 'utf8'));
}

/** `name` and everything it depends on at run time, transitively. */
function dependencyClosure(name: string, seen = new Set<string>()): Set<string> {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dependency of Object.keys(manifestOf(name).dependencies ?? {})) {
    dependencyClosure(dependency, seen);
  }
  return seen;
}

describe('next.config.js — theme font packages', () => {
  it('loads fontkit and wawoff2 natively, not bundled', () => {
    expect(nextConfig.serverExternalPackages).toEqual(expect.arrayContaining(['fontkit', 'wawoff2']));
  });

  it('traces fontkit and its whole dependency closure into the standalone output', () => {
    const includes: string[] = nextConfig.outputFileTracingIncludes['/*'];
    const closure = [...dependencyClosure('fontkit')];
    expect(closure).toEqual(expect.arrayContaining(['fontkit', 'fflate', 'restructure']));
    const missing = closure.filter((name) => !includes.includes(`./node_modules/${name}/**/*`));
    expect(missing).toEqual([]);
  });

  it('traces wawoff2 into the standalone output', () => {
    expect(nextConfig.outputFileTracingIncludes['/*']).toContain('./node_modules/wawoff2/**/*');
  });
});
