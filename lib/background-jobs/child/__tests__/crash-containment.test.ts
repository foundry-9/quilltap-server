/**
 * The job child outlives the same transient failures the server does. It used
 * to exit on every uncaught exception and unhandled rejection — an undici
 * socket error escaping an LLM stream consumer cost every in-flight job and a
 * share of the parent's restart budget.
 */

import { EventEmitter } from 'events';
import { installChildCrashContainment } from '../crash-containment';

type FakeProcess = EventEmitter & { exit: jest.Mock };

function fakeProcess(): FakeProcess {
  const target = new EventEmitter() as FakeProcess;
  target.exit = jest.fn();
  return target;
}

function withCode(error: Error, code: string): Error {
  (error as NodeJS.ErrnoException).code = code;
  return error;
}

function jsonParseError(): SyntaxError {
  try {
    JSON.parse('{"truncated":');
  } catch (error) {
    return error as SyntaxError;
  }
  throw new Error('JSON.parse did not throw');
}

describe('installChildCrashContainment', () => {
  let target: FakeProcess;

  beforeEach(() => {
    target = fakeProcess();
    installChildCrashContainment(target);
  });

  describe('unhandled rejections', () => {
    it.each([
      ['an undici socket error', withCode(new Error('other side closed'), 'UND_ERR_SOCKET')],
      ['a reset connection', withCode(new Error('read ECONNRESET'), 'ECONNRESET')],
      ['a cut-off stream body', new TypeError('terminated')],
      ['a truncated JSON chunk', jsonParseError()],
    ])('carries on after %s', (_name, reason) => {
      target.emit('unhandledRejection', reason);
      expect(target.exit).not.toHaveBeenCalled();
    });

    it.each([
      ['an ordinary error', new Error('boom')],
      ['a non-error reason', 'nope'],
    ])('exits non-zero after %s', (_name, reason) => {
      target.emit('unhandledRejection', reason);
      expect(target.exit).toHaveBeenCalledWith(1);
    });
  });

  describe('uncaught exceptions', () => {
    it.each([
      ['a client disconnect', withCode(new Error('aborted'), 'ECONNRESET')],
      ['a truncated JSON chunk', jsonParseError()],
    ])('carries on after %s', (_name, error) => {
      target.emit('uncaughtException', error);
      expect(target.exit).not.toHaveBeenCalled();
    });

    it('exits non-zero after anything else', () => {
      target.emit('uncaughtException', new Error('boom'));
      expect(target.exit).toHaveBeenCalledWith(1);
    });
  });
});
