/**
 * The fixed id of the one user of a Quilltap instance.
 *
 * Quilltap runs in single-user mode only; every user-owned row the instance
 * itself writes carries this id. An old database could hold rows for older
 * user ids (the 4.17 re-home moved them to this one), so code that acts for
 * the instance reads this id's row rather than "the first row".
 *
 * Its own module, with no imports, so the CLI's core bundle can carry it
 * (`lib/cli-core/index.ts`); `./single-user` re-exports it.
 *
 * @module auth/single-user-id
 */

/** Fixed UUID reserved for the single user. */
export const SINGLE_USER_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

/**
 * The single user's email. A database from before 2.8 holds its user under
 * another id; `getOrCreateSingleUser` recognises that user by this email and
 * moves it to {@link SINGLE_USER_ID}.
 */
export const SINGLE_USER_EMAIL = 'user@localhost.localdomain';
