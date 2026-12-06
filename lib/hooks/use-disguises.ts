'use client'

/**
 * The Disguises' client data: one shelf's disguises and folders, a disguise's
 * portraits and the letters waiting for it — each a TanStack Query read under
 * `queryKeys.disguises`, with the writes as mutations. No polling: the lists
 * and folders refetch on the `disguises` realtime topic, which every disguise
 * or folder write publishes (`lib/realtime/topic-map.ts`). A write refreshes
 * what it changed itself only while the socket is down
 * (`lib/query/refresh-unless-realtime.ts`). Held mail has no topic behind it,
 * so discarding a letter refreshes its list unconditionally.
 *
 * The folder reads and writes are the shared folder hooks'
 * (`lib/hooks/use-item-folders.ts`), bound to the Disguises here.
 *
 * Every write throws a {@link DisguiseRequestError} carrying the server's
 * refusal `code` (`NAME_TAKEN`, …) so a surface can say something readable.
 *
 * @module lib/hooks/use-disguises
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime'
import { disguiseRequest } from '@/lib/disguises/request'
import { itemFolderRefreshKeys, useItemFolderMutations, useItemFolders } from '@/lib/hooks/use-item-folders'
import type { DisguiseFolder } from '@/lib/disguises/folders'
import type { ItemImageSummary } from '@/lib/mount-index/item-family-images'
import type { DisguiseCreateBody, DisguiseUpdateBody, DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import {
  disguiseActionUrl,
  disguiseCollectionUrl,
  disguiseImagesUrl,
  disguiseItemUrl,
  encodeDisguiseContainer,
  type DisguiseContainer,
} from '@/lib/disguises/container'

export { DisguiseRequestError, disguiseRequest } from '@/lib/disguises/request'

/** One letter waiting for a disguise nobody is wearing. */
export interface HeldLetter {
  id: string
  fromName: string
  sentAt: string
  body: string
}

/** The tier key a container's reads are cached under. */
export function disguiseTierKey(container: DisguiseContainer): string {
  return encodeDisguiseContainer(container)
}

/** The held-mail URL of one disguise on its shelf. */
export function disguiseHeldMailUrl(container: DisguiseContainer, disguiseId: string, action: 'held-mail' | 'discard-held-mail'): string {
  return `${disguiseItemUrl(container, disguiseId)}?action=${action}`
}

/** Read the letters waiting for one disguise (a plain fetch, for a confirmation's count). */
export async function fetchHeldMail(container: DisguiseContainer, disguiseId: string, signal?: AbortSignal): Promise<HeldLetter[]> {
  const data = await apiFetch<{ letters?: HeldLetter[] }>(disguiseHeldMailUrl(container, disguiseId, 'held-mail'), { signal })
  return data?.letters ?? []
}

const EMPTY_DISGUISES: DisguiseWithOrigin[] = []
const EMPTY_LETTERS: HeldLetter[] = []

/** One shelf's disguises. Pass null to skip. */
export function useDisguiseList(container: DisguiseContainer | null, opts: { includeArchived: boolean }) {
  const tierKey = container ? disguiseTierKey(container) : 'none'
  // The URL is a pure function of the container, which the key encodes.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- container is left out: tierKey encodes it, and the URL is a pure function of it
  const query = useQuery({
    queryKey: queryKeys.disguises.list(tierKey, { includeArchived: opts.includeArchived }),
    queryFn: async ({ signal }) => {
      const url = `${disguiseCollectionUrl(container as DisguiseContainer)}${opts.includeArchived ? '?includeArchived=true' : ''}`
      const data = await apiFetch<{ disguises?: DisguiseWithOrigin[] }>(url, { signal })
      return data?.disguises ?? []
    },
    enabled: container !== null,
  })
  return { disguises: query.data ?? EMPTY_DISGUISES, loading: query.isLoading, error: query.error }
}

/** One shelf's folder tree (the shared folder hook, Disguise-bound). */
export function useDisguiseFolders(container: DisguiseContainer | null): { folders: DisguiseFolder[]; loading: boolean } {
  return useItemFolders('disguises', container)
}

/** One disguise's portraits. */
export function useDisguiseImages(container: DisguiseContainer | null, disguiseId: string | null) {
  // The URL is a pure function of the container and disguise; the key names the disguise alone.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- container is left out: a disguise id names one disguise on one shelf, so disguiseId alone keys its portraits
  const query = useQuery({
    queryKey: queryKeys.disguises.images(disguiseId ?? 'none'),
    queryFn: ({ signal }) =>
      apiFetch<{ current: string | null; images: ItemImageSummary[] }>(
        disguiseImagesUrl(container as DisguiseContainer, disguiseId as string),
        { signal },
      ),
    enabled: container !== null && disguiseId !== null,
  })
  return { current: query.data?.current ?? null, images: query.data?.images ?? [], loading: query.isLoading }
}

/** The letters waiting for one disguise. Pass a null id to skip. */
export function useDisguiseHeldMail(container: DisguiseContainer | null, disguiseId: string | null) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- container is left out: a disguise id names one disguise on one shelf, so disguiseId alone keys its letters
  const query = useQuery({
    queryKey: queryKeys.disguises.heldMail(disguiseId ?? 'none'),
    queryFn: ({ signal }) => fetchHeldMail(container as DisguiseContainer, disguiseId as string, signal),
    enabled: container !== null && disguiseId !== null,
  })
  return { letters: query.data ?? EMPTY_LETTERS, loading: query.isLoading }
}

/** Discard one, several or all of a disguise's waiting letters. */
export function useDiscardHeldMail(container: DisguiseContainer, disguiseId: string) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (ids: string[] | 'all') =>
      disguiseRequest<{ discarded?: number }>(disguiseHeldMailUrl(container, disguiseId, 'discard-held-mail'), 'POST', { ids }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.disguises.heldMail(disguiseId) }),
  })
  return { discard: mutation.mutateAsync, pending: mutation.isPending }
}

/** The body the editor sends for a create. */
export type DisguiseBody = DisguiseCreateBody
/** The body for an edit: any field, the archive flag, the portrait choice. */
export type DisguisePatch = DisguiseUpdateBody

/**
 * Every disguise and folder write, each against a container named per call.
 */
export function useDisguiseMutations() {
  const queryClient = useQueryClient()
  // Every disguise or folder write publishes `disguises`, which refreshes the
  // lists, folders and reach lists (`topic-map.ts`); the folder writes are
  // the shared folder hook's, with the same strategy.
  const folders = useItemFolderMutations('disguises')
  const mutation = useMutation({
    mutationFn: ({ url, method, body }: { url: string; method: string; body?: unknown }) =>
      disguiseRequest<Record<string, unknown>>(url, method, body),
    onSettled: () => refreshUnlessRealtime(queryClient, itemFolderRefreshKeys('disguises')),
  })
  const run = mutation.mutateAsync

  return {
    pending: mutation.isPending || folders.pending,
    create: async (container: DisguiseContainer, body: DisguiseBody) =>
      (await run({ url: disguiseCollectionUrl(container), method: 'POST', body })).disguise as DisguiseWithOrigin,
    update: async (container: DisguiseContainer, disguiseId: string, body: DisguisePatch) =>
      (await run({ url: disguiseItemUrl(container, disguiseId), method: 'PUT', body })).disguise as DisguiseWithOrigin,
    remove: async (container: DisguiseContainer, disguiseId: string) => {
      const result = await run({ url: disguiseItemUrl(container, disguiseId), method: 'DELETE' })
      // The disguise's held mail went with it; that has no topic.
      queryClient.removeQueries({ queryKey: queryKeys.disguises.heldMail(disguiseId) })
      return result
    },
    duplicate: async (container: DisguiseContainer, disguiseId: string) =>
      (await run({ url: disguiseActionUrl(container, 'duplicate'), method: 'POST', body: { disguiseId } })).disguise as DisguiseWithOrigin,
    copyFromCharacter: async (container: DisguiseContainer, body: { characterId: string; name?: string; folder?: string }) =>
      (await run({ url: disguiseActionUrl(container, 'copy-from-character'), method: 'POST', body })).disguise as DisguiseWithOrigin,
    createFolder: folders.createFolder,
    renameFolder: folders.renameFolder,
    deleteFolder: folders.deleteFolder,
    fileItems: folders.fileItems,
    transfer: async ({ action, ...body }: { action: 'move' | 'copy'; disguiseId: string; from: DisguiseContainer; to: DisguiseContainer }) =>
      (await run({ url: `/api/v1/disguises?action=${action}-to-tier`, method: 'POST', body })).disguise as DisguiseWithOrigin,
  }
}
