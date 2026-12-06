/**
 * `prepareConnection` — the one statement of what a connection needs before
 * first use: the key first, then `qt_text`, then the database's own SQL
 * functions, then a read of page 1 to prove the file opens.
 */

import {
  prepareConnection,
  PLAIN_CONNECTION,
} from '@/lib/database/backends/sqlite/prepare-connection';

/** Everything done to the connection, in the order it happened. */
const mockEvents: string[] = [];

jest.mock('@/lib/database/backends/sqlite/text-codec-function', () => ({
  registerTextCodecFunction: jest.fn(() => {
    mockEvents.push('function:qt_text');
  }),
}));

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const KEY_PRAGMA = `pragma:key = "x'${'07'.repeat(32)}'"`;
const PROBE = 'probe:SELECT count(*) AS cnt FROM sqlite_master';

function fakeDb(options: { probeThrows?: boolean } = {}) {
  return {
    pragma: jest.fn((text: string) => {
      mockEvents.push(`pragma:${text}`);
    }),
    prepare: jest.fn((sql: string) => ({
      get: jest.fn(() => {
        mockEvents.push(`probe:${sql}`);
        if (options.probeThrows) throw new Error('file is not a database');
        return { cnt: 0 };
      }),
    })),
    close: jest.fn(),
  };
}

const register = (name: string) => () => {
  mockEvents.push(`function:${name}`);
};

describe('prepareConnection', () => {
  let savedPepper: string | undefined;

  beforeEach(() => {
    savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
    delete process.env.ENCRYPTION_MASTER_PEPPER;
    mockEvents.length = 0;
  });

  afterEach(() => {
    if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
    else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  });

  it('keys first, registers qt_text and the spec’s functions in order, then probes', () => {
    process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;

    const keyed = prepareConnection(fakeDb() as never, {
      sqlFunctions: [register('first'), register('second')],
    });

    expect(keyed).toBe(true);
    expect(mockEvents).toEqual([KEY_PRAGMA, 'function:qt_text', 'function:first', 'function:second', PROBE]);
  });

  it('reports a plaintext database: no pepper, no key pragma', () => {
    const keyed = prepareConnection(fakeDb() as never, PLAIN_CONNECTION);

    expect(keyed).toBe(false);
    expect(mockEvents).toEqual(['function:qt_text', PROBE]);
  });

  it('hands the connection to each registrar', () => {
    const db = fakeDb();
    const registrar = jest.fn();

    prepareConnection(db as never, { sqlFunctions: [registrar] });

    expect(registrar.mock.calls).toEqual([[db]]);
  });

  it('throws when the file cannot be read, leaving the handle to its owner', () => {
    const db = fakeDb({ probeThrows: true });

    expect(() => prepareConnection(db as never, PLAIN_CONNECTION)).toThrow('file is not a database');
    expect(db.close).not.toHaveBeenCalled();
  });

  it('issues nothing but the key pragma: tuning belongs to the opener', () => {
    process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;
    const db = fakeDb();

    prepareConnection(db as never, PLAIN_CONNECTION);

    expect(db.pragma.mock.calls).toEqual([[KEY_PRAGMA.slice('pragma:'.length)]]);
  });
});
