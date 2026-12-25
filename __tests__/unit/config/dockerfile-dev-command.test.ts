/**
 * The development target of the `Dockerfile` starts the dev supervisor itself,
 * not `npm run dev` (#863).
 *
 * As a container's first process npm ends on `docker stop` without passing
 * SIGTERM to the script it started, so the container exited 1 and the server
 * was killed without closing its databases. Run directly, the supervisor
 * passes the signal on and exits with the server's code.
 */

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../..');

/** The `CMD` of one build stage, as its JSON array. */
function stageCommand(dockerfile: string, stage: string): string[] {
  const lines = dockerfile.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${stage}\\s*$`, 'i').test(line));
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^FROM\s/i.test(line));
  const body = end === -1 ? rest : rest.slice(0, end);
  const cmd = body.filter((line) => /^CMD\s/.test(line)).at(-1);
  expect(cmd).toBeDefined();
  return JSON.parse(cmd!.replace(/^CMD\s+/, '')) as string[];
}

describe('the Dockerfile development target', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

  it('does not put npm in front of the server, which would swallow docker stop', () => {
    const command = stageCommand(dockerfile, 'development');
    expect(command[0]).not.toMatch(/(^|\/)(npm|npx)$/);
  });

  it('runs what `npm run dev` runs', () => {
    const command = stageCommand(dockerfile, 'development');
    const [tool, ...args] = pkg.scripts.dev.split(/\s+/);
    expect(command).toEqual([`node_modules/.bin/${tool}`, ...args]);
  });
});
