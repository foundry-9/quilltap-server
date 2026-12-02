/**
 * The Disguises' client-side request helper: POST / PUT / DELETE JSON,
 * turning a refusal into a {@link DisguiseRequestError} carrying the server's
 * `code` (`NAME_TAKEN`, `INVALID_SHAPE`, …). A binding of `createItemRequest`
 * (`lib/mount-index/item-request.ts`).
 *
 * Client-safe.
 *
 * @module lib/disguises/request
 */

import { createItemRequest } from '@/lib/mount-index/item-request'

const bound = createItemRequest('DisguiseRequestError', 'The disguise would not oblige')

/** A refused write, with the server's code and details. */
export const DisguiseRequestError = bound.RequestError
export type DisguiseRequestError = InstanceType<typeof DisguiseRequestError>

/** POST / PUT / DELETE JSON, turning a refusal into a {@link DisguiseRequestError}. */
export const disguiseRequest = bound.request
