/**
 * The bind address (`lib/net/bind-address.ts`): `QUILLTAP_HOST` is the
 * setting, `HOSTNAME` counts only when it holds an IP address or `localhost`,
 * and the default is loopback. `server.ts` takes its address from here and
 * nowhere else.
 *
 * @jest-environment node
 */

import { describe, it, expect } from '@jest/globals';
import { resolveBindAddress } from '@/lib/net/bind-address';
import { isLoopbackAddress } from '@/lib/net/ip-classifier';
import { readSourceFiles, stripComments } from '../../../helpers/source-tree';

describe('resolveBindAddress', () => {
  it('uses loopback when neither variable is set', () => {
    expect(resolveBindAddress({})).toEqual({ address: '127.0.0.1', source: 'default', loopback: true });
  });

  it.each(['myhost', 'build-box.example.com', 'fedora-workstation'])(
    'ignores a machine name in HOSTNAME (%s) and binds loopback',
    (name) => {
      expect(resolveBindAddress({ hostname: name })).toEqual({
        address: '127.0.0.1',
        source: 'default',
        loopback: true,
        ignoredHostname: name,
      });
    },
  );

  it.each([
    ['0.0.0.0', '0.0.0.0', false],
    ['::', '::', false],
    ['[::]', '::', false],
    ['192.168.1.20', '192.168.1.20', false],
    ['127.0.0.1', '127.0.0.1', true],
    ['localhost', 'localhost', true],
  ])('uses an address in HOSTNAME (%s)', (value, address, loopback) => {
    expect(resolveBindAddress({ hostname: value })).toEqual({ address, source: 'HOSTNAME', loopback });
  });

  it('lets QUILLTAP_HOST win over HOSTNAME', () => {
    expect(resolveBindAddress({ quilltapHost: '127.0.0.1', hostname: '0.0.0.0' })).toEqual({
      address: '127.0.0.1',
      source: 'QUILLTAP_HOST',
      loopback: true,
    });
    expect(resolveBindAddress({ quilltapHost: '0.0.0.0', hostname: 'myhost' })).toEqual({
      address: '0.0.0.0',
      source: 'QUILLTAP_HOST',
      loopback: false,
    });
  });

  it('takes the brackets off a bracketed IPv6 QUILLTAP_HOST', () => {
    expect(resolveBindAddress({ quilltapHost: '[::1]' })).toEqual({ address: '::1', source: 'QUILLTAP_HOST', loopback: true });
    expect(resolveBindAddress({ quilltapHost: '[::]' })).toEqual({ address: '::', source: 'QUILLTAP_HOST', loopback: false });
  });

  it('ignores an empty QUILLTAP_HOST', () => {
    expect(resolveBindAddress({ quilltapHost: '', hostname: '0.0.0.0' })).toEqual({
      address: '0.0.0.0',
      source: 'HOSTNAME',
      loopback: false,
    });
    expect(resolveBindAddress({ quilltapHost: '   ' })).toEqual({ address: '127.0.0.1', source: 'default', loopback: true });
  });
});

describe('isLoopbackAddress', () => {
  it.each(['127.0.0.1', '127.1.2.3', '::1', '[::1]', 'localhost', 'LOCALHOST', '::ffff:127.0.0.1'])(
    'is true for %s',
    (address) => {
      expect(isLoopbackAddress(address)).toBe(true);
    },
  );

  it.each(['0.0.0.0', '::', '192.168.1.20', '10.0.0.5', 'fe80::1', 'myhost', '::ffff:192.168.1.20'])(
    'is false for %s',
    (address) => {
      expect(isLoopbackAddress(address)).toBe(false);
    },
  );
});

describe('server.ts', () => {
  const [server] = readSourceFiles({ roots: ['server.ts'] });
  const code = stripComments(server.text);

  it('takes its bind address from resolveBindAddress', () => {
    expect(code).toMatch(/resolveBindAddress\(\{\s*quilltapHost: process\.env\.QUILLTAP_HOST,\s*hostname: process\.env\.HOSTNAME,?\s*\}\)/);
  });

  it('reads HOSTNAME nowhere else', () => {
    expect(code.match(/process\.env\.HOSTNAME/g)).toHaveLength(1);
    expect(code.match(/process\.env\.QUILLTAP_HOST\b/g)).toHaveLength(1);
  });

  it('warns when the bind is not loopback', () => {
    expect(code).toMatch(/if \(!bind\.loopback\) \{\s*moduleLogger\.warn\(/);
  });
});
