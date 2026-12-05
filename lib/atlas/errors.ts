/**
 * Atlas refusals — every "no" the Atlas's mutations can say, each with the
 * `code` the routes answer with. A refusal is a 409 unless it says otherwise;
 * the routes map them in one place (`lib/atlas/routes/responses.ts`). A
 * binding of `defineItemRefusals` (`lib/mount-index/item-refusals.ts`).
 *
 * Client-safe: plain classes.
 *
 * @module lib/atlas/errors
 */

import { defineItemRefusals, type NamedItemRefusalCode } from '@/lib/mount-index/item-refusals';

export type AtlasRefusalCode = NamedItemRefusalCode;

const refusals = defineItemRefusals<AtlasRefusalCode>({
  family: 'Atlas',
  nameTakenMessage: (name) => `An entry named "${name}" is already filed in this tier`,
});

/** The base of every Atlas refusal. */
export const AtlasRefusal = refusals.Refusal;
export type AtlasRefusal = InstanceType<typeof AtlasRefusal>;

/** A malformed request the schema could not catch (a 400). */
export const AtlasShapeError = refusals.ShapeError;
export type AtlasShapeError = InstanceType<typeof AtlasShapeError>;

/** A live entry in this tier already has that canonical name, case-insensitively (a 409). */
export const AtlasNameTakenError = refusals.NameTakenError;
export type AtlasNameTakenError = InstanceType<typeof AtlasNameTakenError>;
