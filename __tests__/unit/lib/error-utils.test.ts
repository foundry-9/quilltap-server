/**
 * Unit tests for lib/error-utils.ts
 * Tests client-safe error handling utilities: the error door
 * (`getErrorMessage`) and its logger companion (`toError`), refactor 4.17
 * shared-utilities spec §5.3, Phase 10.
 */

import { getErrorMessage, toError } from '@/lib/error-utils';

describe('getErrorMessage', () => {
  describe('Error instances', () => {
    it('should extract message from Error instance', () => {
      const error = new Error('Something went wrong');
      expect(getErrorMessage(error)).toBe('Something went wrong');
    });

    it('should extract message from custom Error subclass', () => {
      class CustomError extends Error {
        constructor(message: string) {
          super(message);
          this.name = 'CustomError';
        }
      }
      const error = new CustomError('Custom error occurred');
      expect(getErrorMessage(error)).toBe('Custom error occurred');
    });

    it('should handle Error with empty message', () => {
      const error = new Error('');
      expect(getErrorMessage(error)).toBe('');
    });

    it('should handle TypeError', () => {
      const error = new TypeError('Type mismatch');
      expect(getErrorMessage(error)).toBe('Type mismatch');
    });

    it('should handle RangeError', () => {
      const error = new RangeError('Value out of range');
      expect(getErrorMessage(error)).toBe('Value out of range');
    });
  });

  describe('string errors', () => {
    it('should return string error as-is', () => {
      expect(getErrorMessage('Simple error string')).toBe('Simple error string');
    });

    it('should handle empty string', () => {
      expect(getErrorMessage('')).toBe('');
    });

    it('should handle multiline strings', () => {
      const multiline = 'Line 1\nLine 2\nLine 3';
      expect(getErrorMessage(multiline)).toBe(multiline);
    });
  });

  describe('other types', () => {
    it('should convert number to string', () => {
      expect(getErrorMessage(404)).toBe('404');
    });

    it('should convert boolean to string', () => {
      expect(getErrorMessage(false)).toBe('false');
    });

    it('should handle array', () => {
      const error = ['error', 'array'];
      expect(getErrorMessage(error)).toBe('error,array');
    });

    it('should handle object with toString', () => {
      const error = { toString: () => 'Custom toString' };
      expect(getErrorMessage(error)).toBe('Custom toString');
    });

    it('should use fallback for plain object', () => {
      const error = { foo: 'bar' };
      expect(getErrorMessage(error)).toBe('Unknown error');
    });

    it('should use fallback for nested object', () => {
      const error = { nested: { key: 'value' } };
      expect(getErrorMessage(error)).toBe('Unknown error');
    });
  });

  describe('null and undefined', () => {
    it('should use fallback for null', () => {
      expect(getErrorMessage(null)).toBe('Unknown error');
    });

    it('should use fallback for undefined', () => {
      expect(getErrorMessage(undefined)).toBe('Unknown error');
    });
  });

  describe('custom fallback', () => {
    it('should use custom fallback for null', () => {
      expect(getErrorMessage(null, 'Custom fallback')).toBe('Custom fallback');
    });

    it('should use custom fallback for undefined', () => {
      expect(getErrorMessage(undefined, 'No error provided')).toBe('No error provided');
    });

    it('should use custom fallback for plain object', () => {
      expect(getErrorMessage({ foo: 'bar' }, 'Invalid error')).toBe('Invalid error');
    });

    it('should not use custom fallback for valid Error', () => {
      const error = new Error('Real error');
      expect(getErrorMessage(error, 'Fallback')).toBe('Real error');
    });

    it('should not use custom fallback for string', () => {
      expect(getErrorMessage('String error', 'Fallback')).toBe('String error');
    });

    it('should not use custom fallback for empty string', () => {
      expect(getErrorMessage('', 'Fallback')).toBe('');
    });
  });

  describe('edge cases', () => {
    it('should handle Symbol', () => {
      const sym = Symbol('test');
      const result = getErrorMessage(sym);
      expect(result).toBe('Symbol(test)');
    });

    it('should handle function', () => {
      const fn = function testFunc() {};
      const result = getErrorMessage(fn);
      expect(typeof result).toBe('string');
    });

    it('should handle BigInt', () => {
      const bigInt = BigInt(9007199254740991);
      expect(getErrorMessage(bigInt)).toBe('9007199254740991');
    });

    it('should handle Date object', () => {
      const date = new Date('2026-01-22T12:00:00Z');
      const result = getErrorMessage(date);
      expect(result).toContain('2026');
    });

    it('should handle RegExp', () => {
      const regex = /test/g;
      const result = getErrorMessage(regex);
      expect(result).toBe('/test/g');
    });
  });

  describe('plain objects with a message', () => {
    it('reads the string message of a plain object', () => {
      expect(getErrorMessage({ message: 'Rate limit reached' })).toBe('Rate limit reached');
    });

    it('prefers the message over the fallback', () => {
      expect(getErrorMessage({ message: 'Body too large', code: 413 }, 'Failed to save')).toBe('Body too large');
    });

    it('returns an empty message as it is, like an Error with an empty message', () => {
      expect(getErrorMessage({ message: '' }, 'Fallback')).toBe('');
    });

    it('prefers the message over a custom toString', () => {
      expect(getErrorMessage({ message: 'From message', toString: () => 'From toString' })).toBe('From message');
    });

    it('reads an Error-shaped object from another realm', () => {
      const foreign = { name: 'TypeError', message: 'x is not a function', stack: 'TypeError: …' };
      expect(getErrorMessage(foreign)).toBe('x is not a function');
    });

    it('ignores a message that is not a string', () => {
      expect(getErrorMessage({ message: 42 })).toBe('Unknown error');
      expect(getErrorMessage({ message: { text: 'nested' } }, 'Fallback')).toBe('Fallback');
    });
  });

  describe('plain objects without a message', () => {
    it('uses the default fallback', () => {
      expect(getErrorMessage({ status: 500 })).toBe('Unknown error');
    });

    it('uses a custom fallback, an empty one included', () => {
      expect(getErrorMessage({ status: 500 }, 'Failed to load')).toBe('Failed to load');
      expect(getErrorMessage({ status: 500 }, '')).toBe('');
    });

    it('uses the fallback for an object with no prototype instead of throwing', () => {
      expect(getErrorMessage(Object.create(null), 'Fallback')).toBe('Fallback');
    });
  });

  describe('null, undefined and a thrown string, as a caught value', () => {
    const caught = (thrown: unknown): unknown => {
      try {
        throw thrown;
      } catch (e) {
        return e;
      }
    };

    it('reads a thrown null as the fallback, not "null"', () => {
      expect(getErrorMessage(caught(null))).toBe('Unknown error');
      expect(getErrorMessage(caught(null), '')).toBe('');
    });

    it('reads a thrown undefined as the fallback, not "undefined"', () => {
      expect(getErrorMessage(caught(undefined))).toBe('Unknown error');
      expect(getErrorMessage(caught(undefined), 'Failed to save')).toBe('Failed to save');
    });

    it('reads a thrown string as itself, never the fallback', () => {
      expect(getErrorMessage(caught('disk full'))).toBe('disk full');
      expect(getErrorMessage(caught('disk full'), 'Failed to save')).toBe('disk full');
    });
  });
});

describe('toError', () => {
  it('returns an Error as it is', () => {
    const error = new RangeError('Value out of range');
    expect(toError(error)).toBe(error);
  });

  it('wraps a thrown string', () => {
    const result = toError('disk full');
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe('disk full');
  });

  it('wraps a plain object with a message', () => {
    const result = toError({ message: 'Rate limit reached', status: 429 });
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe('Rate limit reached');
  });

  it('wraps a plain object without a message as "Unknown error"', () => {
    expect(toError({ status: 500 }).message).toBe('Unknown error');
  });

  it('wraps null and undefined as "Unknown error"', () => {
    expect(toError(null).message).toBe('Unknown error');
    expect(toError(undefined).message).toBe('Unknown error');
  });

  it('wraps a number as its text', () => {
    expect(toError(404).message).toBe('404');
  });
});
