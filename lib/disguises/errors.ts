/**
 * Disguise refusals — every "no" the Disguises' mutations can say, each with
 * the `code` the routes answer with. A refusal is a 409 unless it says
 * otherwise; the routes map them in one place (`lib/disguises/routes/responses.ts`).
 * A binding of `defineItemRefusals` (`lib/mount-index/item-refusals.ts`).
 *
 * Client-safe: plain classes.
 *
 * @module lib/disguises/errors
 */

import { defineItemRefusals, type NamedItemRefusalCode } from '@/lib/mount-index/item-refusals';

export type DisguiseRefusalCode = NamedItemRefusalCode;

const refusals = defineItemRefusals<DisguiseRefusalCode>({
  family: 'Disguise',
  nameTakenMessage: (name) => `A disguise named "${name}" is already kept on this shelf`,
});

/** The base of every Disguise refusal. */
export const DisguiseRefusal = refusals.Refusal;
export type DisguiseRefusal = InstanceType<typeof DisguiseRefusal>;

/** A malformed request the schema could not catch (a 400). */
export const DisguiseShapeError = refusals.ShapeError;
export type DisguiseShapeError = InstanceType<typeof DisguiseShapeError>;

/** A live disguise in this tier already has that name, case-insensitively (a 409). */
export const DisguiseNameTakenError = refusals.NameTakenError;
export type DisguiseNameTakenError = InstanceType<typeof DisguiseNameTakenError>;
