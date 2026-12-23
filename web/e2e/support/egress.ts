/**
 * What the server under test tried to reach outside this machine. Nothing it
 * sends may leave: a spec's made-up key and text would go to a real provider,
 * and a spec that needs the network passes only where there is one.
 *
 * Two parts, both given to the server through its environment, which the job
 * child inherits:
 *
 *   - `egress-guard.mjs`, loaded into every Node process ahead of its own
 *     code, refuses and records any connection or name lookup that is not
 *     loopback, whichever client or agent made it.
 *   - A listener that calls itself the HTTP proxy, for a program that is not
 *     Node (`curl` in a chat's terminal). It refuses and records whatever it is
 *     asked for. A program that ignores the proxy variables is not stopped.
 *
 * Node's own proxy support (`NODE_USE_ENV_PROXY`) is left off on purpose. It
 * covers `fetch` and the default agents only (`safeFetch`, which has no agent,
 * goes round it), and it would take those from the guard, which knows which
 * process asked.
 *
 * Node built-ins only.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** One attempt to reach an outside host. It was refused. */
export interface OutsideAttempt {
  host: string;
  port: number | null;
  /** The program that tried: `main.mjs` is the server, `child-entry.mjs` its job child. */
  process: string;
  how: 'connect' | 'udp' | 'dns' | 'proxy';
}

interface GuardLine {
  pid: number;
  process: string;
  guarded?: true;
  refused?: 'connect' | 'udp' | 'dns';
  host?: string;
  port?: number | null;
}

const describe = ({ host, port, process: program, how }: OutsideAttempt) => `${host}${port ? `:${port}` : ''} (${how}, from ${program})`;

export class OutsideWatch {
  /** From the listener; the guard's are in the log. */
  private readonly proxied: OutsideAttempt[] = [];
  private readonly expected = new Set<string>();
  /** Declared since the last check, so a declaration nothing bears out is found. */
  private readonly declared = new Set<string>();
  /** How much of the log and of the listener's list the last check had seen. */
  private readonly checked = { refused: 0, proxied: 0 };
  /** The log as it was when the watch stopped; its file is gone by then. */
  private final: GuardLine[] | null = null;

  private constructor(private readonly log: string, private readonly listener: Server) {
    listener.on('request', (request, response) => {
      const { hostname, port } = new URL(request.url ?? '/', 'http://unnamed.invalid');
      this.proxied.push({ host: hostname, port: Number(port) || 80, process: 'a program using the proxy', how: 'proxy' });
      response.writeHead(403).end();
    });
    listener.on('connect', (request, socket) => {
      const { hostname, port } = new URL(`https://${request.url ?? ''}`);
      this.proxied.push({ host: hostname, port: Number(port) || 443, process: 'a program using the proxy', how: 'proxy' });
      socket.on('error', () => undefined);
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
  }

  /** Begin one, whose record is kept in `folder`. */
  static async start(folder: string): Promise<OutsideWatch> {
    const listener = createServer();
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    return new OutsideWatch(join(folder, 'egress.log'), listener);
  }

  /** What the server's environment needs. */
  get env(): Record<string, string> {
    const proxy = `http://127.0.0.1:${(this.listener.address() as AddressInfo).port}`;
    const direct = 'localhost,127.0.0.1,::1';
    return {
      // A file URL, whose spaces are encoded: NODE_OPTIONS is split at spaces.
      NODE_OPTIONS: `--import=${pathToFileURL(join(__dirname, 'egress-guard.mjs')).href}`,
      QUILLTAP_E2E_EGRESS_LOG: this.log,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ALL_PROXY: proxy,
      NO_PROXY: direct,
      http_proxy: proxy,
      https_proxy: proxy,
      all_proxy: proxy,
      no_proxy: direct,
    };
  }

  /** The programs the guard is loaded in, by name (`main.mjs`, `child-entry.mjs`). */
  get guarded(): string[] {
    return this.lines().flatMap((line) => (line.guarded ? [line.process] : []));
  }

  /** Every attempt since the instance started, the guard's first. */
  get attempts(): OutsideAttempt[] {
    return [...this.refused(), ...this.proxied];
  }

  /**
   * Say that this test makes the server try to reach `host` (one exact name),
   * for a test of the block itself. The attempt is still refused, and the test
   * fails if there is none. It holds until the instance stops, since the
   * server's background work may try again after the test.
   */
  expectAttempt(host: string): void {
    this.expected.add(host);
    this.declared.add(host);
  }

  /** What is wrong since the last check, as a message, or null. */
  problem(): string | null {
    const refused = this.refused();
    const fresh = [...refused.slice(this.checked.refused), ...this.proxied.slice(this.checked.proxied)];
    this.checked.refused = refused.length;
    this.checked.proxied = this.proxied.length;
    const surprises = new Set(fresh.filter(({ host }) => !this.expected.has(host)).map(describe));
    const unmet = [...this.declared].filter((host) => !fresh.some((attempt) => attempt.host === host));
    this.declared.clear();
    const said: string[] = [];
    if (surprises.size > 0) {
      said.push(
        `The server tried to leave the machine, and was refused:\n${[...surprises].map((line) => `  - ${line}`).join('\n')}\n` +
          'Point what the spec sets up at the provider stand-in (web/e2e/README.md, "Nothing leaves the machine").',
      );
    }
    if (unmet.length > 0) said.push(`The test said the server would try to reach ${unmet.join(', ')}, and it did not.`);
    return said.join('\n') || null;
  }

  /** Keep the record and close the listener. Called once the server has stopped. */
  async stop(): Promise<void> {
    if (this.final) return;
    this.final = this.lines();
    this.listener.closeAllConnections();
    await new Promise<void>((resolve) => this.listener.close(() => resolve()));
  }

  private refused(): OutsideAttempt[] {
    return this.lines().flatMap((line): OutsideAttempt[] =>
      line.refused ? [{ host: line.host ?? '', port: line.port ?? null, process: line.process, how: line.refused }] : [],
    );
  }

  private lines(): GuardLine[] {
    if (this.final) return this.final;
    if (!existsSync(this.log)) return [];
    // A line still being written has no newline yet; the next read has it.
    return readFileSync(this.log, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as GuardLine);
  }
}
