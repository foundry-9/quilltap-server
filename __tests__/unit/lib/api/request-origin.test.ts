/**
 * The request-origin gate shared by the HTTP gate (server/app.ts) and the WebSocket upgrade.
 */

import {
  allowedHostsFromEnv,
  allowedOriginsFromEnv,
  checkRequestOrigin,
  hostnameOf,
  isAllowedHost,
} from '@/lib/api/request-origin';

const mockDebug = jest.fn();
jest.mock('@/lib/logger', () => ({
  logger: { child: () => ({ debug: (...args: unknown[]) => mockDebug(...args) }) },
}));

const none = { origins: [] as string[], hostPatterns: [] as string[] };
const api = { requireSameOrigin: true, allowedHosts: [] as string[], allowedOrigins: none, loopbackBind: true };
const page = { requireSameOrigin: false, allowedHosts: [] as string[], allowedOrigins: none, loopbackBind: true };

describe('hostnameOf', () => {
  it('strips ports and keeps IPv6 brackets', () => {
    expect(hostnameOf('LocalHost:3000')).toBe('localhost');
    expect(hostnameOf('[::1]:3000')).toBe('[::1]');
    expect(hostnameOf('192.168.1.5')).toBe('192.168.1.5');
  });
});

describe('isAllowedHost', () => {
  const LOOPBACK = ['localhost:3000', 'app.localhost', '127.0.0.1:3000', '127.0.0.2', '[::1]:3000', '[::ffff:7f00:1]:3000'];
  const ELSEWHERE = ['10.0.0.7:3000', '192.168.1.20', '0.0.0.0:3000', '[fe80::1]:3000', '[2001:db8::5]', '[::]:3000'];

  it.each([true, false])('answers to loopback names and addresses (loopback bind: %s)', (loopbackBind) => {
    for (const host of LOOPBACK) expect([host, isAllowedHost(host, [], loopbackBind)]).toEqual([host, true]);
  });

  it('answers to any IP address when the bind is not loopback', () => {
    for (const host of ELSEWHERE) expect([host, isAllowedHost(host, [], false)]).toEqual([host, true]);
  });

  it('refuses an unlisted IP address that is not loopback when the bind is', () => {
    for (const host of ELSEWHERE) expect([host, isAllowedHost(host, [], true)]).toEqual([host, false]);
  });

  it('answers to a listed IP address under a loopback bind, and to no other', () => {
    const listed = ['192.168.1.20', '[2001:db8::5]'];
    expect(isAllowedHost('192.168.1.20:3000', listed, true)).toBe(true);
    expect(isAllowedHost('[2001:DB8::5]:3000', listed, true)).toBe(true);
    expect(isAllowedHost('192.168.1.21:3000', listed, true)).toBe(false);
    expect(isAllowedHost('[2001:db8::6]:3000', listed, true)).toBe(false);
  });

  it.each([true, false])('refuses an unknown host name (loopback bind: %s)', (loopbackBind) => {
    expect(isAllowedHost('attacker.example:3000', [], loopbackBind)).toBe(false);
    expect(isAllowedHost('localhost.attacker.example', [], loopbackBind)).toBe(false);
    expect(isAllowedHost('127.0.0.1.attacker.example', [], loopbackBind)).toBe(false);
  });

  it.each([true, false])('answers to configured names and wildcard subdomains (loopback bind: %s)', (loopbackBind) => {
    expect(isAllowedHost('quill.example.com', ['quill.example.com'], loopbackBind)).toBe(true);
    expect(isAllowedHost('a.example.com', ['*.example.com'], loopbackBind)).toBe(true);
    expect(isAllowedHost('example.com', ['*.example.com'], loopbackBind)).toBe(false);
    expect(isAllowedHost('badexample.com', ['*.example.com'], loopbackBind)).toBe(false);
  });
});

describe('allowedHostsFromEnv', () => {
  it('reads BASE_URL and QUILLTAP_ALLOWED_HOSTS', () => {
    expect(
      allowedHostsFromEnv({
        BASE_URL: 'https://Quill.Example.com/app',
        QUILLTAP_ALLOWED_HOSTS: ' nas.local , *.lan:3000 ,',
      }),
    ).toEqual(['quill.example.com', 'nas.local', '*.lan']);
  });

  it('ignores an unparseable BASE_URL', () => {
    expect(allowedHostsFromEnv({ BASE_URL: 'not a url' })).toEqual([]);
  });
});

describe('checkRequestOrigin', () => {
  it('allows a same-origin browser request', () => {
    expect(
      checkRequestOrigin(
        { host: 'localhost:3000', origin: 'http://localhost:3000', secFetchSite: 'same-origin' },
        api,
      ),
    ).toEqual({ ok: true });
  });

  it('allows a non-browser request with no Origin or Sec-Fetch-Site', () => {
    expect(checkRequestOrigin({ host: '127.0.0.1:3000', origin: null, secFetchSite: null }, api).ok).toBe(true);
  });

  it('refuses a cross-site API request by Origin', () => {
    const verdict = checkRequestOrigin(
      { host: 'localhost:3000', origin: 'https://evil.example', secFetchSite: null },
      api,
    );
    expect(verdict.ok).toBe(false);
  });

  it('refuses a cross-site API request by Sec-Fetch-Site even without Origin', () => {
    for (const site of ['cross-site', 'same-site']) {
      expect(checkRequestOrigin({ host: 'localhost:3000', origin: null, secFetchSite: site }, api).ok).toBe(false);
    }
  });

  it('refuses another port on the same machine', () => {
    const verdict = checkRequestOrigin(
      { host: 'localhost:3000', origin: 'http://localhost:5173', secFetchSite: null },
      api,
    );
    expect(verdict.ok).toBe(false);
  });

  it('refuses the opaque null Origin', () => {
    expect(checkRequestOrigin({ host: 'localhost:3000', origin: 'null', secFetchSite: null }, api).ok).toBe(false);
  });

  it('refuses any request addressed to an unknown host, pages included', () => {
    const input = { host: 'rebound.example:3000', origin: null, secFetchSite: 'none' };
    expect(checkRequestOrigin(input, api).ok).toBe(false);
    expect(checkRequestOrigin(input, page).ok).toBe(false);
  });

  it('refuses a request with no Host', () => {
    expect(checkRequestOrigin({ host: '', origin: null, secFetchSite: null }, page).ok).toBe(false);
  });

  it('lets a page navigation arrive from another site', () => {
    expect(
      checkRequestOrigin({ host: 'localhost:3000', origin: null, secFetchSite: 'cross-site' }, page).ok,
    ).toBe(true);
  });

  it('accepts a configured public origin behind a proxy that rewrites Host', () => {
    expect(
      checkRequestOrigin(
        { host: '127.0.0.1:3000', origin: 'https://quill.example.com', secFetchSite: 'same-origin' },
        {
          requireSameOrigin: true,
          allowedHosts: ['quill.example.com'],
          allowedOrigins: { origins: ['https://quill.example.com'], hostPatterns: [] },
        },
      ).ok,
    ).toBe(true);
  });

  describe('origins named by BASE_URL match whole', () => {
    const fromBaseUrl = (baseUrl: string) => ({
      requireSameOrigin: true,
      allowedHosts: allowedHostsFromEnv({ BASE_URL: baseUrl }),
      allowedOrigins: allowedOriginsFromEnv({ BASE_URL: baseUrl }),
    });

    it('refuses another port on the BASE_URL host', () => {
      const verdict = checkRequestOrigin(
        { host: 'localhost:3000', origin: 'http://localhost:4000', secFetchSite: null },
        fromBaseUrl('http://localhost:3000'),
      );
      expect(verdict.ok).toBe(false);
    });

    it('refuses another scheme on the BASE_URL host', () => {
      const verdict = checkRequestOrigin(
        { host: '127.0.0.1:3000', origin: 'http://quill.example.com', secFetchSite: null },
        fromBaseUrl('https://quill.example.com'),
      );
      expect(verdict.ok).toBe(false);
    });

    it('accepts the BASE_URL origin itself, default port included', () => {
      expect(
        checkRequestOrigin(
          { host: '127.0.0.1:3000', origin: 'https://quill.example.com', secFetchSite: null },
          fromBaseUrl('https://Quill.Example.com:443/app'),
        ).ok,
      ).toBe(true);
    });

    it('matches QUILLTAP_ALLOWED_HOSTS entries by host name, wildcards included', () => {
      const env = { QUILLTAP_ALLOWED_HOSTS: '*.lan,nas.local' };
      const options = {
        requireSameOrigin: true,
        allowedHosts: allowedHostsFromEnv(env),
        allowedOrigins: allowedOriginsFromEnv(env),
      };
      expect(
        checkRequestOrigin({ host: '127.0.0.1:3000', origin: 'https://box.lan:8443', secFetchSite: null }, options).ok,
      ).toBe(true);
      expect(
        checkRequestOrigin({ host: '127.0.0.1:3000', origin: 'http://nas.local:9000', secFetchSite: null }, options).ok,
      ).toBe(true);
    });
  });

  describe('the address the server is bound to', () => {
    const SETTINGS = ['QUILLTAP_HOST', 'HOSTNAME', 'BASE_URL', 'QUILLTAP_ALLOWED_HOSTS'] as const;
    const saved = new Map<string, string | undefined>();

    beforeEach(() => {
      for (const name of SETTINGS) {
        saved.set(name, process.env[name]);
        delete process.env[name];
      }
    });

    afterEach(() => {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    /** As `server/app.ts` and the upgrades ask: nothing but whether the origin half applies. */
    const ask = (host: string, origin: string | null = null, requireSameOrigin = true) =>
      checkRequestOrigin({ host, origin, secFetchSite: null }, { requireSameOrigin });

    const refused = {
      ok: false,
      reason: 'host not allowed (192.168.1.20); add it to QUILLTAP_ALLOWED_HOSTS',
    };

    it('refuses an unlisted IP address on the default bind, with and without an Origin, pages included', () => {
      expect(ask('192.168.1.20:3000')).toEqual(refused);
      expect(ask('192.168.1.20:3000', 'http://192.168.1.20:3000')).toEqual(refused);
      expect(ask('192.168.1.20:3000', null, false)).toEqual(refused);
    });

    it.each([
      ['QUILLTAP_HOST', '127.0.0.1', false],
      ['QUILLTAP_HOST', 'localhost', false],
      ['QUILLTAP_HOST', '::1', false],
      ['QUILLTAP_HOST', '0.0.0.0', true],
      ['QUILLTAP_HOST', '192.168.1.20', true],
      ['HOSTNAME', '127.0.0.1', false],
      ['HOSTNAME', '0.0.0.0', true],
      ['HOSTNAME', 'my-machine', false],
    ] as const)('reads the bind from %s=%s', (name, value, answered) => {
      process.env[name] = value;
      expect(ask('192.168.1.20:3000', 'http://192.168.1.20:3000').ok).toBe(answered);
      expect(ask('localhost:3000', 'http://localhost:3000').ok).toBe(true);
      expect(ask('rebound.example:3000').ok).toBe(false);
    });

    it('goes by QUILLTAP_HOST when both are set', () => {
      process.env.QUILLTAP_HOST = '127.0.0.1';
      process.env.HOSTNAME = '0.0.0.0';
      expect(ask('192.168.1.20:3000')).toEqual(refused);
    });

    it.each([
      ['QUILLTAP_ALLOWED_HOSTS', 'nas.local, 192.168.1.20', '192.168.1.20:3000'],
      ['QUILLTAP_ALLOWED_HOSTS', '[2001:DB8::5]', '[2001:db8::5]:3000'],
      ['BASE_URL', 'http://192.168.1.20:3000', '192.168.1.20:3000'],
      ['BASE_URL', 'http://[2001:db8::5]:3000/', '[2001:db8::5]:3000'],
    ])('answers on a loopback bind to an IP address that %s=%s names', (name, value, host) => {
      process.env[name] = value;
      expect(ask(host, `http://${host}`)).toEqual({ ok: true });
      expect(ask('192.168.1.99:3000').ok).toBe(false);
    });

    it('takes the bind from the caller when it is given', () => {
      process.env.QUILLTAP_HOST = '0.0.0.0';
      const input = { host: '192.168.1.20:3000', origin: null, secFetchSite: null };
      expect(checkRequestOrigin(input, { requireSameOrigin: true, loopbackBind: true })).toEqual(refused);
      delete process.env.QUILLTAP_HOST;
      expect(checkRequestOrigin(input, { requireSameOrigin: true, loopbackBind: false })).toEqual({ ok: true });
    });

    it('names the setting that decided the bind in a debug line when it refuses a Host', () => {
      mockDebug.mockClear();
      process.env.HOSTNAME = '127.0.0.1';
      ask('192.168.1.20:3000');
      expect(mockDebug).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ host: '192.168.1.20', loopbackBind: true, bindSource: 'HOSTNAME' }),
      );
    });
  });
});
