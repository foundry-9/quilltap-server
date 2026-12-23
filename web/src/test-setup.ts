import { vi } from 'vitest';

/**
 * Run before every spec file (`setupFiles` of the `test` target in
 * `angular.json`).
 *
 * `vi.waitFor` gives up after one second unless told otherwise, and some five
 * hundred waits in the specs take that default. A wait ends as soon as its
 * check passes, so the limit only matters when the machine is slow: on a busy
 * runner a view that loads its code on first use took longer than a second and
 * the spec failed, a different one each run. The default is raised here, once;
 * a wait that names its own limit keeps it.
 */
const WAIT_LIMIT_MS = 10_000;

const waitFor = vi.waitFor.bind(vi);

vi.waitFor = ((check: Parameters<typeof waitFor>[0], options?: Parameters<typeof waitFor>[1]) =>
  waitFor(check, options === undefined ? { timeout: WAIT_LIMIT_MS } : typeof options === 'number' ? options : { timeout: WAIT_LIMIT_MS, ...options })) as typeof vi.waitFor;
