/**
 * @jest-environment node
 *
 * The CLI reads a server's error body by the server's own rule: the shared
 * table of bodies, __tests__/unit/lib/api/error-body-cases.fixture.json, run
 * against `errorSentence` and `httpError` in
 * packages/quilltap/lib/cli/server-client.js. The web client's side is
 * __tests__/unit/lib/query/api-error-message.test.ts; both must agree on
 * every row.
 *
 * The CLI keeps no copy of the rule: `errorSentence` is
 * lib/api/contract/errors.ts, reached through the generated core bundle.
 */

const path = require('path');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const fixture = require('../../lib/api/error-body-cases.fixture.json');
const { errorSentence, httpError } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'server-client'));

describe('quilltap CLI error bodies vs. the shared table', () => {
  it.each(fixture.cases.map((c) => [c.name, c.body, c.sentence]))('%s', (_name, body, sentence) => {
    expect(errorSentence(body)).toBe(sentence);
    // A refusal's message is the sentence, or the status when the body had none.
    expect(httpError(400, body).message).toBe(sentence ?? 'HTTP 400');
  });

  it('an absent body has no sentence', () => {
    expect(errorSentence(undefined)).toBeNull();
    expect(httpError(502, undefined).message).toBe('HTTP 502');
  });

  it('a validation failure shows its sentence once, not the category and its issues again', () => {
    const body = {
      error: 'Validation error',
      message: 'tuning.boostCap: Expected number',
      details: [{ code: 'invalid_type', path: ['tuning', 'boostCap'], message: 'Expected number' }],
    };
    expect(httpError(400, body, { prefix: 'Replay failed' }).message).toBe('Replay failed: tuning.boostCap: Expected number');
  });

  it('a body whose sentence is its error still lists the issues in details', () => {
    const body = { error: 'Invalid request body', details: [{ path: ['name'], message: 'Required' }] };
    expect(httpError(400, body).message).toBe('Invalid request body: name Required');
  });

  it('reads the rule from the generated core, not a copy', () => {
    const core = require(path.join(QUILLTAP_PKG, 'lib', 'cli-core.generated'));
    expect(typeof core.errorSentence).toBe('function');
    for (const c of fixture.cases) expect(core.errorSentence(c.body) ?? null).toBe(c.sentence);
  });
});
