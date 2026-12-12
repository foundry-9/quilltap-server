'use strict';

/**
 * A stand-in for the running Quilltap server in the CLI's tests. Every call
 * to a server goes through lib/cli/server-client.js, which first asks the
 * status endpoint which instance lock the server holds and compares it with
 * the instance's lock file. These helpers write that lock file and answer the
 * status endpoint to match, so a test's own `fetch` stand-in sees only the
 * command's request.
 *
 * The lock names this test process. assessLock calls a lock under the asker's
 * own PID stale, so the CLI never finds this "server" through the lock: a test
 * names it with --port (or --server-url) and the identity check confirms it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const STATUS_PATH = '/api/v1/system/status';

/**
 * Write `<root>/data/quilltap.lock` for a server held by `pid`, and return
 * `{ pid, startedAt }`, the pair the status endpoint must report.
 */
function writeServerLock(root, { pid = process.pid, startedAt = new Date().toISOString(), port = null } = {}) {
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), JSON.stringify({
    pid,
    hostname: os.hostname(),
    startedAt,
    lastHeartbeat: now,
    environment: 'local',
    processTitle: 'node',
    processArgv0: process.argv[0],
    history: [],
    ...(port ? { port } : {}),
  }));
  return { pid, startedAt };
}

/** The status endpoint's body for a server holding `lock` (`{ pid, startedAt }`, or null). */
function statusBody(lock, extra = {}) {
  return { service: 'quilltap', version: '4.17.0', uptimeSeconds: 5, ready: true, locked: false, lock, ...extra };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Whether a fetched URL is the identity check's. */
function isStatusUrl(url) {
  return String(url).replace(/\?.*$/, '').endsWith(STATUS_PATH);
}

/**
 * A `fetch` stand-in: the status endpoint answers as the server holding
 * `lock`; every other request goes to `handler(url, init)`.
 */
function fetchWithStatus(lock, handler) {
  return jest.fn(async (url, init) => {
    if (isStatusUrl(url)) return jsonResponse(200, statusBody(lock));
    return handler(url, init);
  });
}

/** The calls a `fetch` stand-in received, without the identity checks: `[url, init]` each. */
function apiCalls(fetchMock) {
  return fetchMock.mock.calls.filter(([url]) => !isStatusUrl(url));
}

module.exports = { STATUS_PATH, writeServerLock, statusBody, jsonResponse, isStatusUrl, fetchWithStatus, apiCalls };
