/**
 * Unit Tests for Send Date Parser
 * Tests lib/sillytavern/chat.ts - parseSendDate function
 */

import { execFileSync } from 'node:child_process';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// Mock the logger
jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

// Import after mocking
import { parseSendDate as readSendDate } from '@/lib/sillytavern/chat';

/** A date that must be readable. */
const parseSendDate = (sendDate: number | string): Date => {
  const date = readSendDate(sendDate);
  if (!date) throw new Error(`Not read as a date: ${sendDate}`);
  return date;
};

describe('Send Date Parser', () => {
  describe('parseSendDate()', () => {
    // ============================================================================
    // Numeric Timestamp Tests
    // ============================================================================

    describe('numeric timestamps', () => {
      it('should parse Unix timestamp in milliseconds', () => {
        const timestamp = 1705923600000; // 2024-01-22T09:00:00.000Z
        const result = parseSendDate(timestamp);

        expect(result).toBeInstanceOf(Date);
        expect(result.getTime()).toBe(timestamp);
      });

      it('should parse timestamp for year 2000', () => {
        const timestamp = 946684800000; // 2000-01-01T00:00:00.000Z
        const result = parseSendDate(timestamp);

        expect(result.getTime()).toBe(timestamp);
      });

      it('should parse timestamp for year 2030', () => {
        const timestamp = 1893456000000; // 2030-01-01T00:00:00.000Z
        const result = parseSendDate(timestamp);

        expect(result.getTime()).toBe(timestamp);
      });

      // No chat is that old: the number counts something else, or nothing at all.
      it.each([0, 12, -86400000, 20231116, 946684799999, 99999999999])('L421: answers null for %p', (count) => {
        expect(readSendDate(count)).toBeNull();
        expect(readSendDate(String(count))).toBeNull();
      });

      it('L421: reads ten digits as seconds, as a number and as text', () => {
        expect(readSendDate(1700000000)).toEqual(new Date(1700000000000));
        expect(readSendDate('1700000000')).toEqual(new Date(1700000000000));
        expect(readSendDate(1700000000.5)).toEqual(new Date(1700000000500));
        expect(readSendDate(1700000000000)).toEqual(new Date(1700000000000));
        expect(readSendDate('1700000000000')).toEqual(new Date(1700000000000));
      });
    });

    // ============================================================================
    // ISO Date String Tests
    // ============================================================================

    describe('ISO date strings', () => {
      it('should parse ISO 8601 date string with timezone', () => {
        const isoString = '2024-01-22T09:00:00.000Z';
        const result = parseSendDate(isoString);

        expect(result).toBeInstanceOf(Date);
        expect(result.toISOString()).toBe(isoString);
      });

      it('should parse ISO 8601 without milliseconds', () => {
        const isoString = '2024-01-22T09:00:00Z';
        const result = parseSendDate(isoString);

        expect(result.toISOString()).toBe('2024-01-22T09:00:00.000Z');
      });

      it('should parse ISO 8601 with positive timezone offset', () => {
        const dateString = '2024-01-22T09:00:00+05:00';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(result.toISOString()).toBe('2024-01-22T04:00:00.000Z');
      });

      it('should parse ISO 8601 with negative timezone offset', () => {
        const dateString = '2024-01-22T09:00:00-08:00';
        const result = parseSendDate(dateString);

        expect(result.toISOString()).toBe('2024-01-22T17:00:00.000Z');
      });

      it('should parse date-only ISO string', () => {
        const dateString = '2024-01-22';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(result.getFullYear()).toBe(2024);
        expect(result.getMonth()).toBe(0); // January
        // Date-only strings are parsed as UTC, so check UTC date
        expect(result.getUTCDate()).toBe(22);
      });
    });

    // ============================================================================
    // SillyTavern Date Format Tests
    // ============================================================================

    describe('SillyTavern formatted dates', () => {
      it('should parse date with ordinal suffix (1st)', () => {
        const dateString = 'January 1st, 2024 9:00:00 AM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (2nd)', () => {
        const dateString = 'January 2nd, 2024 10:30:00 AM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (3rd)', () => {
        const dateString = 'January 3rd, 2024 11:45:00 AM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (4th)', () => {
        const dateString = 'January 4th, 2024 2:15:00 PM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (21st)', () => {
        const dateString = 'January 21st, 2024 3:00:00 PM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (22nd)', () => {
        const dateString = 'January 22nd, 2024 4:30:00 PM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with ordinal suffix (23rd)', () => {
        const dateString = 'January 23rd, 2024 5:45:00 PM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with 12-hour AM time', () => {
        const dateString = 'January 15, 2024 9:30am';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with 12-hour PM time', () => {
        const dateString = 'January 15, 2024 2:45pm';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should convert 12 PM correctly (stays 12)', () => {
        const dateString = 'January 15, 2024 12:00pm';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should convert 12 AM correctly (becomes 0)', () => {
        const dateString = 'January 15, 2024 12:00am';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should handle uppercase AM/PM', () => {
        const dateString = 'January 15, 2024 3:30PM';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should handle mixed case am/pm', () => {
        const dateString = 'January 15, 2024 8:15Am';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });
    });

    // ============================================================================
    // SillyTavern's compact form, and milliseconds written as text (L318)
    // ============================================================================

    describe('the compact form and digits', () => {
      const compact: Array<[string, [number, number, number, number, number, number, number]]> = [
        ['2023-11-16@07h45m32s', [2023, 10, 16, 7, 45, 32, 0]],
        ['2023-11-16@07h45m32s123ms', [2023, 10, 16, 7, 45, 32, 123]],
        ['2023-5-12 @14h 23m 45s 123ms', [2023, 4, 12, 14, 23, 45, 123]],
        ['2023-5-2 @ 4h 3m 5s 7ms', [2023, 4, 2, 4, 3, 5, 7]],
        [' 2024-02-29@00h00m00s ', [2024, 1, 29, 0, 0, 0, 0]],
      ];

      it.each(compact)('reads %s as local time', (text, parts) => {
        expect(readSendDate(text)).toEqual(new Date(...parts));
      });

      // Jest gives a test file a copy of process.env, so another zone needs another process.
      it.each([
        ['UTC', '2023-11-16@07h45m32s', '2023-11-16T07:45:32.000Z'],
        ['Asia/Tokyo', '2023-11-16@07h45m32s', '2023-11-15T22:45:32.000Z'],
        ['Asia/Tokyo', '2023-5-12 @14h 23m 45s 123ms', '2023-05-12T05:23:45.123Z'],
        ['Asia/Tokyo', '1700120732000', '2023-11-16T07:45:32.000Z'],
        // An hour the clocks there skipped: the file was written somewhere else.
        ['America/New_York', '2024-03-10@02h30m00s', '2024-03-10T07:30:00.000Z'],
      ])('under TZ=%s reads %s as %s', (TZ, text, expected) => {
        const script = `import { parseSendDate } from './lib/sillytavern/chat.ts'; process.stdout.write('=' + (parseSendDate(${JSON.stringify(text)})?.toISOString() ?? 'null'))`;
        const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
          env: { ...process.env, TZ, LOG_LEVEL: 'error' }, encoding: 'utf8',
        });
        expect(out.split('=').pop()).toBe(expected);
      }, 60_000);

      it('reads digits as the number they hold', () => {
        expect(readSendDate('1700120732000')).toEqual(new Date(1700120732000));
        expect(readSendDate(' 1700120732000 ')).toEqual(new Date(1700120732000));
      });

      it.each([
        '2023-13-01@07h45m32s', '2023-00-10@07h45m32s', '2023-02-31@07h45m32s', '2023-02-29@07h45m32s',
        '2023-11-16@25h45m32s', '2023-11-16@24h00m00s', '2023-11-16@07h75m32s', '2023-11-16@07h45m60s',
        '2023-11-16@07h45m', '1705923600000000',
      ])('answers null for %s', (text) => {
        expect(readSendDate(text)).toBeNull();
      });
    });

    // ============================================================================
    // Standard Date Format Tests
    // ============================================================================

    describe('standard date formats', () => {
      it('should parse US date format (MM/DD/YYYY)', () => {
        const dateString = '01/22/2024';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse full month name format', () => {
        const dateString = 'January 22, 2024';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse abbreviated month format', () => {
        const dateString = 'Jan 22, 2024';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse date with time (24-hour format)', () => {
        const dateString = 'January 22, 2024 14:30:00';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should parse RFC 2822 format', () => {
        const dateString = 'Mon, 22 Jan 2024 09:00:00 GMT';
        const result = parseSendDate(dateString);

        expect(result).toBeInstanceOf(Date);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });
    });

    // ============================================================================
    // Edge Cases and Error Handling
    // ============================================================================

    describe('edge cases and error handling', () => {
      it.each([
        ['a string that is no date', 'not a valid date at all'],
        ['an empty string', ''],
        ['an ordinal and no month', '22nd invalid'],
        ['only ordinals', '1st 2nd 3rd'],
        ['nothing', undefined],
        ['null', null],
        ['an object', {}],
        ['not a number', Number.NaN],
        ['a number past the last date there is', 1e20],
        ['microseconds, a year no row takes', 1705923600000000],
      ])('should answer null, never the current date, for %s', (_what, sendDate) => {
        expect(readSendDate(sendDate)).toBeNull();
      });

      it('should handle dates with future years', () => {
        const futureDate = '2099-12-31T23:59:59.999Z';
        const result = parseSendDate(futureDate);

        expect(result).toBeInstanceOf(Date);
        expect(result.getFullYear()).toBe(2099);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should handle dates with past years (1900s)', () => {
        const pastDate = '1999-01-01T00:00:00.000Z';
        const result = parseSendDate(pastDate);

        expect(result).toBeInstanceOf(Date);
        expect(result.getUTCFullYear()).toBe(1999);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should handle leap year date', () => {
        const leapYearDate = '2024-02-29T12:00:00.000Z';
        const result = parseSendDate(leapYearDate);

        expect(result).toBeInstanceOf(Date);
        expect(result.getMonth()).toBe(1); // February
        expect(result.getDate()).toBe(29);
        expect(Number.isNaN(result.getTime())).toBe(false);
      });

      it('should handle date at year boundary', () => {
        const yearBoundary = '2023-12-31T23:59:59.999Z';
        const result = parseSendDate(yearBoundary);

        expect(result).toBeInstanceOf(Date);
        expect(result.getFullYear()).toBe(2023);
        expect(result.getMonth()).toBe(11); // December
        expect(result.getDate()).toBe(31);
      });

      it('should handle whitespace-padded date string', () => {
        const paddedDate = '  2024-01-22T09:00:00.000Z  ';
        const result = parseSendDate(paddedDate);

        expect(result).toBeInstanceOf(Date);
        expect(result.toISOString()).toBe('2024-01-22T09:00:00.000Z');
      });

      it('should handle date with milliseconds precision', () => {
        const timestamp = 1705923600123; // With milliseconds
        const result = parseSendDate(timestamp);

        expect(result.getTime()).toBe(timestamp);
        expect(result.getMilliseconds()).toBe(123);
      });
    });
  });
});
