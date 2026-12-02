/**
 * Disguise refusals — every "no" the Disguises' mutations can say, each with
 * the `code` the routes answer with. A refusal is a 409 unless it says
 * otherwise; the routes map them in one place (`lib/disguises/routes/responses.ts`).
 *
 * Client-safe: plain classes.
 *
 * @module lib/disguises/errors
 */

export type DisguiseRefusalCode = 'NAME_TAKEN' | 'INVALID_SHAPE';

/** The base of every Disguise refusal. */
export class DisguiseRefusal extends Error {
  constructor(
    readonly code: DisguiseRefusalCode,
    message: string,
    readonly status: 400 | 409 = 409,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'DisguiseRefusal';
  }
}

/** A malformed request the schema could not catch (a 400). */
export class DisguiseShapeError extends DisguiseRefusal {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super('INVALID_SHAPE', message, 400, details);
    this.name = 'DisguiseShapeError';
  }
}

/** A live disguise in this tier already has that name, case-insensitively (a 409). */
export class DisguiseNameTakenError extends DisguiseRefusal {
  constructor(readonly disguiseName: string, readonly existingId: string) {
    super('NAME_TAKEN', `A disguise named "${disguiseName}" is already kept on this shelf`, 409, {
      name: disguiseName,
      existingId,
    });
    this.name = 'DisguiseNameTakenError';
  }
}
