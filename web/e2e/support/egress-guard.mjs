/**
 * The end-to-end harness's block on the server's outside connections. Not part
 * of the product: `egress.ts` loads it into the server under test, and into
 * every Node process the server starts (the job child, a worker thread, `node`
 * in a terminal), through `NODE_OPTIONS=--import`. It runs before any of the
 * program's own code.
 *
 * Everything Node sends goes through one of the functions replaced here:
 * `fetch` and the SDKs built on it, `http` / `https` / `http2` with any agent,
 * `ws`, and raw sockets all open their connection with
 * `net.Socket.prototype.connect`; UDP goes through `dgram`; a name is looked up
 * through `dns`. A loopback address (or a local socket) goes on as before. Any
 * other is refused as a machine with no network would refuse it, and written to
 * the file `QUILLTAP_E2E_EGRESS_LOG` names, one JSON object a line, so that the
 * harness can fail the test.
 *
 * Plain JavaScript and Node built-ins only, since Node loads it as it is.
 */

import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { basename } from 'node:path';

const LOG = process.env.QUILLTAP_E2E_EGRESS_LOG;
if (!LOG) throw new Error('egress-guard.mjs needs QUILLTAP_E2E_EGRESS_LOG.');

const PROCESS = basename(process.argv[1] ?? 'node');

function write(entry) {
  appendFileSync(LOG, `${JSON.stringify({ pid: process.pid, process: PROCESS, ...entry })}\n`);
}

/** Whether a host is this machine's loopback: by name or by address, never by looking it up. */
function isLoopback(host) {
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '').replace(/^::ffff:(?=\d+\.)/, '');
  if (name === 'localhost' || name.endsWith('.localhost') || name === '::1') return true;
  return net.isIPv4(name) && name.startsWith('127.');
}

function refusal(how, host, port, code) {
  const where = port ? `${host}:${port}` : String(host);
  write({ refused: how, host: String(host), port: port ? Number(port) : null });
  return Object.assign(new Error(`${how} ${code} ${where} (the end-to-end harness lets nothing leave the machine)`), {
    code,
    syscall: how,
    hostname: String(host),
  });
}

/** Put `replacement` in `owner[name]`'s place, keeping what hangs on the function (such as its promisify form). */
function replace(owner, name, replacement) {
  const original = owner[name];
  const { length: _length, name: _name, prototype: _prototype, ...rest } = Object.getOwnPropertyDescriptors(original);
  owner[name] = Object.defineProperties(replacement(original), rest);
}

// TCP and TLS. The arguments are connect's own (options | port, host | path),
// or the one array Node's own callers pass, whose first entry is the options.
replace(net.Socket.prototype, 'connect', (original) => function connect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === 'object' && first !== null
    ? first
    : Number.isNaN(Number(first)) ? { path: first } : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = options.host || 'localhost';
  if (options.path || isLoopback(host)) return original.apply(this, args);
  const error = refusal('connect', host, options.port, 'ENETUNREACH');
  this.connecting = true;
  process.nextTick(() => this.destroy(error));
  return this;
});

// UDP: send(message, [offset, length,] port, address, callback) and connect(port, address, callback).
for (const [name, from] of [['send', 1], ['connect', 0]]) {
  replace(dgram.Socket.prototype, name, (original) => function guarded(...args) {
    const at = args.findIndex((value, index) => index >= from && typeof value === 'string');
    if (at === -1 || isLoopback(args[at])) return original.apply(this, args);
    const error = refusal('udp', args[at], args[at - 1], 'ENETUNREACH');
    const callback = args.at(-1);
    process.nextTick(() => (typeof callback === 'function' ? callback(error) : this.emit('error', error)));
    return undefined;
  });
}

// Names. An address passes `lookup` (nothing is asked of anyone); every other
// query goes to a name server, whatever the name, and is refused.
const passesLookup = (host) => !host || net.isIP(String(host)) !== 0 || isLoopback(host);
const QUERIES = /^(resolve|reverse)/;

function guardCallbacks(owner, name, passes) {
  replace(owner, name, (original) => function guarded(...args) {
    if (passes(args[0])) return original.apply(this, args);
    const callback = args.at(-1);
    if (typeof callback !== 'function') return original.apply(this, args); // Node reports the misuse itself.
    const error = refusal('dns', args[0], null, 'ENOTFOUND');
    process.nextTick(() => callback(error));
    return {};
  });
}
function guardPromises(owner, name, passes) {
  replace(owner, name, (original) => async function guarded(...args) {
    if (passes(args[0])) return original.apply(this, args);
    throw refusal('dns', args[0], null, 'ENOTFOUND');
  });
}
const queriesOf = (owner) =>
  Object.getOwnPropertyNames(owner).filter((name) => QUERIES.test(name) && typeof owner[name] === 'function');

guardCallbacks(dns, 'lookup', passesLookup);
guardPromises(dns.promises, 'lookup', passesLookup);
for (const owner of [dns, dns.Resolver.prototype, Object.getPrototypeOf(dns.Resolver.prototype)]) {
  for (const name of queriesOf(owner)) guardCallbacks(owner, name, () => false);
}
for (const owner of [dns.promises, dns.promises.Resolver.prototype]) {
  for (const name of queriesOf(owner)) guardPromises(owner, name, () => false);
}

// `import { lookup } from 'node:dns'` reads a copy made earlier; bring the copies up to date.
syncBuiltinESMExports();

// The harness will not use a server that has not said this.
write({ guarded: true });
