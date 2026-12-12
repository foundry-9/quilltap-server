/**
 * @jest-environment node
 */
import {
  parseUrlPatterns,
  urlMatchesPatterns,
} from '@/plugins/dist/qtap-plugin-curl/url-validator';

const allow = (p: string) => parseUrlPatterns(p);

describe('curl plugin: allowlist matching', () => {
  it('does not let a wildcard host match across the URL', () => {
    const p = allow('*.example.com');
    expect(urlMatchesPatterns('https://api.example.com/x', p)).toBe(true);
    expect(urlMatchesPatterns('https://attacker.net/x.example.com', p)).toBe(false);
    expect(urlMatchesPatterns('https://attacker.net/?q=.example.com', p)).toBe(false);
    expect(urlMatchesPatterns('https://a.example.com.attacker.net/', p)).toBe(false);
  });

  it('matches exact hosts on any path, default port only', () => {
    const p = allow('api.github.com');
    expect(urlMatchesPatterns('https://api.github.com/repos/x', p)).toBe(true);
    expect(urlMatchesPatterns('http://api.github.com/', p)).toBe(true);
    expect(urlMatchesPatterns('https://api.github.com:8443/', p)).toBe(false);
    expect(urlMatchesPatterns('https://evil.api.github.com.x.io/', p)).toBe(false);
  });

  it('honours scheme, port and path in a pattern', () => {
    expect(urlMatchesPatterns('http://x.com/', allow('https://x.com'))).toBe(false);
    expect(urlMatchesPatterns('https://x.com:8443/', allow('x.com:8443'))).toBe(true);
    const p = allow('https://x.com/v1/*');
    expect(urlMatchesPatterns('https://x.com/v1/a', p)).toBe(true);
    expect(urlMatchesPatterns('https://x.com/v1/a/b', p)).toBe(true);
    expect(urlMatchesPatterns('https://x.com/v2/a', p)).toBe(false);
    expect(urlMatchesPatterns('https://x.com/v10/a', allow('https://x.com/v1'))).toBe(false);
  });

  it('allows nothing when there are no patterns', () => {
    expect(urlMatchesPatterns('https://example.com/', [])).toBe(false);
  });
});
