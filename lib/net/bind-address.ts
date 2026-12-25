/**
 * The address the server listens on, decided once.
 *
 * `QUILLTAP_HOST` is the setting: when it is set and not empty, it is the bind
 * address. `HOSTNAME` is read only when it holds an address a launcher or a
 * container would set — an IPv4 or IPv6 literal (with or without brackets) or
 * `localhost` — because many shells and distributions export `HOSTNAME` as
 * the machine's own name. Any other `HOSTNAME` value is ignored and reported
 * back so the caller can say so. Otherwise the bind is `127.0.0.1`.
 *
 * Pure: it reads nothing from the process. `server/main.ts` binds what it
 * decides; the instance lock records it and the Almanack prints it.
 */

import { isIP } from 'node:net';
import { isLoopbackAddress, normalizeHost } from './ip-classifier';

/** Where the bind address came from. */
export type BindAddressSource = 'QUILLTAP_HOST' | 'HOSTNAME' | 'default';

export interface BindAddressDecision {
  /** The address to pass to `listen`. */
  address: string;
  /** Which setting supplied it. */
  source: BindAddressSource;
  /** True when the address reaches only this machine. */
  loopback: boolean;
  /**
   * The `HOSTNAME` value that was not used because it is not an address
   * (a machine's name). Absent when `HOSTNAME` was unset, empty, used, or not
   * consulted because `QUILLTAP_HOST` was set.
   */
  ignoredHostname?: string;
}

/** The address used when neither variable supplies one. */
export const DEFAULT_BIND_ADDRESS = '127.0.0.1';

/** True when `HOSTNAME` holds an address a launcher or container would set. */
function isAddressLike(value: string): boolean {
  const host = normalizeHost(value);
  return host === 'localhost' || isIP(host) !== 0;
}

/** `listen` takes a bare IPv6 literal; `[::]` is how a URL writes one. */
function unbracket(value: string): string {
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

/**
 * Decide the bind address from the two environment values (pass
 * `process.env.QUILLTAP_HOST` and `process.env.HOSTNAME`).
 */
export function resolveBindAddress(env: {
  quilltapHost?: string | undefined;
  hostname?: string | undefined;
}): BindAddressDecision {
  const quilltapHost = env.quilltapHost?.trim();
  if (quilltapHost) {
    const address = unbracket(quilltapHost);
    return { address, source: 'QUILLTAP_HOST', loopback: isLoopbackAddress(address) };
  }

  const hostname = env.hostname?.trim();
  if (hostname) {
    if (isAddressLike(hostname)) {
      const address = unbracket(hostname);
      return { address, source: 'HOSTNAME', loopback: isLoopbackAddress(address) };
    }
    return { address: DEFAULT_BIND_ADDRESS, source: 'default', loopback: true, ignoredHostname: hostname };
  }

  return { address: DEFAULT_BIND_ADDRESS, source: 'default', loopback: true };
}
