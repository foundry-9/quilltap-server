/**
 * The per-address connect timeout, and that both processes that call
 * providers set it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { CONNECT_ATTEMPT_TIMEOUT_MS, raiseConnectAttemptTimeout } from '@/lib/net/connect-attempt-timeout';

const original = getDefaultAutoSelectFamilyAttemptTimeout();
afterEach(() => setDefaultAutoSelectFamilyAttemptTimeout(original));

describe('raiseConnectAttemptTimeout', () => {
  it("raises Node's default", () => {
    setDefaultAutoSelectFamilyAttemptTimeout(250);
    raiseConnectAttemptTimeout();
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(CONNECT_ATTEMPT_TIMEOUT_MS);
  });

  it('keeps a longer timeout already set', () => {
    setDefaultAutoSelectFamilyAttemptTimeout(3_000);
    raiseConnectAttemptTimeout();
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(3_000);
  });

  it.each(['server/main.ts', 'lib/background-jobs/child/child-entry.ts'])('is called by %s', (file) => {
    expect(readFileSync(join(process.cwd(), file), 'utf8')).toMatch(/^\s*raiseConnectAttemptTimeout\(\);$/m);
  });
});
