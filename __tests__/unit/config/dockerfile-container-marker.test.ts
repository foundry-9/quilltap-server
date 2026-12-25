/**
 * Every image that runs the server says it is a container (#944).
 *
 * The server no longer takes an `/app` folder for a sign of Docker, so on a
 * runtime that leaves no `/.dockerenv` (Podman, containerd) the variable is all
 * it has: without it the instance would not be the volume at `/app/quilltap`.
 */

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../..');

/** The lines of one build stage. */
function stageLines(file: string, stage: string): string[] {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  const start = lines.findIndex((line) => new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${stage}\\s*$`, 'i').test(line));
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^FROM\s/i.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

describe('the container marker', () => {
  it.each([
    ['Dockerfile', 'development'],
    ['Dockerfile', 'production'],
    ['Dockerfile.ci', 'production'],
  ])('%s sets DOCKER_CONTAINER=true in its %s stage', (file, stage) => {
    expect(stageLines(file, stage)).toContain('ENV DOCKER_CONTAINER=true');
  });
});
