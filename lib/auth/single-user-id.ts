/**
 * The fixed id of the one user of a Quilltap instance.
 *
 * Quilltap runs in single-user mode only; every user-owned row the instance
 * itself writes carries this id. A table can still hold rows for older user
 * ids (`chat_settings` keeps rows for retired ids), so code that acts for the
 * instance reads this id's row rather than "the first row".
 *
 * Its own module, with no imports, so the CLI's core bundle can carry it
 * (`lib/cli-core/index.ts`); `./single-user` re-exports it.
 *
 * @module auth/single-user-id
 */

/** Fixed UUID reserved for the single user. */
export const SINGLE_USER_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
