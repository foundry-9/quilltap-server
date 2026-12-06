/**
 * The item transfer route, stated once — the handler behind a family's
 * `POST …?action=move-to-tier` / `?action=copy-to-tier`
 * `{ <idKey>, from: { scope, id }, to: { scope, id } }`.
 *
 * It parses the body (the action comes from the dispatch, not the body),
 * finds the item at its source (a 404 names the family's item), resolves the
 * destination provisioning a missing store (`ensure: true`; none is a 400),
 * runs the family's bound transfer (`createItemTransfer`,
 * `item-transfer.ts`) and answers `{ <resultKey>: landed }`. A refusal
 * answers through the family's error mapping (`withItemErrors`).
 *
 * Server-only.
 *
 * @module lib/mount-index/item-transfer-route
 */

import type { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { badRequest, notFound, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { withItemErrors, type ItemErrorKind } from '@/lib/mount-index/item-folder-routes';
import type { ItemTransferAction, ItemTransferParams } from '@/lib/mount-index/item-transfer';

/** One tier reference in a transfer body. */
interface TierRef<S extends string> {
  scope: S;
  id?: string | null;
}

/** How a family binds its transfer route. */
export interface ItemTransferRouteConfig<S extends string, K extends string, R, L, Out> {
  /** The body schema; `action` is set from the dispatch before parsing. */
  schema: { parse(input: unknown): { action: ItemTransferAction; from: TierRef<S>; to: TierRef<S> } & Record<K, string> };
  /** The body key naming the item (`entryId`), also its key on the debug line. */
  idKey: K;
  /** The debug log tag (`[Atlas transfer]`) and context. */
  logTag: string;
  context: string;
  /** The 404's label when the item is not at its source (`Atlas entry`). */
  notFoundLabel: string;
  /** The response key the landed item is answered under (`entry`). */
  resultKey: string;
  errors: ItemErrorKind;
  resolveLocation(
    scope: S,
    id: string | null | undefined,
    repos: RepositoryContainer,
    userId: string,
    opts?: { ensure?: boolean },
  ): Promise<L | null>;
  find(location: L, id: string): Promise<R | null>;
  /** The family's bound transfer (`createItemTransfer`); the route answers with what landed. */
  transfer(repos: RepositoryContainer, params: ItemTransferParams<R, L>): Promise<{ landed: Out }>;
}

/** Bind the transfer route for one family; call the result with the action's mode. */
export function createItemTransferRoute<S extends string, K extends string, R, L, Out>(
  config: ItemTransferRouteConfig<S, K, R, L, Out>,
): (mode: ItemTransferAction) => (req: NextRequest, ctx: RequestContext) => Promise<NextResponse> {
  const withErrors = withItemErrors(config.errors);
  return (mode) =>
    withErrors(async (req: NextRequest, { user, repos }: RequestContext) => {
      const raw = (await req.json()) as Record<string, unknown>;
      const body = config.schema.parse({ ...raw, action: mode });
      const itemId = body[config.idKey];
      const source = await config.resolveLocation(body.from.scope, body.from.id, repos, user.id);
      const record = source ? await config.find(source, itemId) : null;
      if (!source || !record) return notFound(config.notFoundLabel);

      const destination = await config.resolveLocation(body.to.scope, body.to.id, repos, user.id, { ensure: true });
      if (!destination) return badRequest('Invalid destination');

      const { landed } = await config.transfer(repos, { action: body.action, source, destination, record, userId: user.id });
      logger.debug(`${config.logTag} Done`, { action: body.action, [config.idKey]: itemId, to: body.to.scope, context: config.context });
      return successResponse({ [config.resultKey]: landed });
    });
}
