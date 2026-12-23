'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiErrorMessage, apiFetch, ApiFetchError } from '@/lib/query/fetcher'
import { postChatAction } from './chat-actions'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeFallbackPoll, useRealtimeRefetchInterval, useRealtimeTopic } from '@/hooks/useRealtime'
import { showErrorToast, showInfoToast } from '@/lib/toast'
import { useOpenTasksQueueAction } from '@/components/tools/tasks-queue/hooks/useOpenTasksQueueAction'
import { resolveMessageAvatar } from '@/lib/ui/salon/message-avatar'
import { indexAvatarTimeline, type SalonAvatarSegment } from '@/lib/chat/salon-avatar'
import { EMPTY_DISGUISE_OVERLAY, type DisguiseOverlay } from '@/lib/hooks/use-disguise-ledger'
import type { Chat, Message } from '@/components/chat/types'

/** Fallback re-read cadence for the avatar watch, while the socket is down. */
const AVATAR_POLL_INTERVAL_MS = 5000
/** How long the avatar watch waits before giving up on a generation. */
const AVATAR_WATCH_TIMEOUT_MS = 2 * 60_000
/** Fallback re-read cadence for the avatar timeline, while the socket is down. */
const AVATAR_TIMELINE_FALLBACK_POLL_MS = 30_000

/**
 * The Salon's faces: the regenerate-avatar action with its watch for the new
 * image, and `getMessageAvatar` — the name, title and face each bubble wears,
 * from the chat's avatar timeline (`lib/chat/salon-avatar.ts`) and, for a
 * seat in disguise, its disguise ledger: a bubble carries the name in force
 * when it was written, with a mask glyph ("W, as P") for the operator.
 */
export function useSalonAvatars({
  chatId: id,
  chat,
  fetchChat,
  disguises = EMPTY_DISGUISE_OVERLAY,
}: {
  chatId: string
  chat: Chat | null
  fetchChat: () => Promise<void>
  /** The chat's disguise overlay (`useDisguiseLedger`); empty when nobody is disguised. */
  disguises?: DisguiseOverlay
}) {
  // --- Avatar generation watch ---
  // After triggering avatar generation, watch for the participant's avatar URL
  // to change and then refresh the chat.
  //
  // The live signal is a `chats:<id>` hint, published when the
  // CHARACTER_AVATAR_GENERATION job's writes commit — normally the very first
  // check finds the new avatar. The interval is the fallback for a dropped
  // socket, and the expiry keeps a failed generation from watching forever.
  const openTasksQueue = useOpenTasksQueueAction('CHARACTER_AVATAR_GENERATION')
  const [avatarWatch, setAvatarWatch] = useState<
    { characterId: string; snapshotAvatarUrl: string | null; expiresAt: number } | null
  >(null)

  const checkAvatarUpdate = useCallback(async (watch: {
    characterId: string
    snapshotAvatarUrl: string | null
  }) => {
    try {
      const data = await apiFetch<{ chat?: { participants?: Array<{ character?: { id?: string; avatarUrl?: string | null } }> } }>(
        `/api/v1/chats/${id}`, { cache: 'no-store' },
      )
      // Check the enriched participant avatar URL — this changes when avatarOverrides update
      const updatedParticipant = data.chat?.participants?.find(
        (p) => p.character?.id === watch.characterId
      )
      const newAvatarUrl = updatedParticipant?.character?.avatarUrl ?? null
      if (newAvatarUrl && newAvatarUrl !== watch.snapshotAvatarUrl) {
        setAvatarWatch(null)
        await fetchChat()
        showInfoToast('Avatar updated')
      }
    } catch {
      // Silently keep watching.
    }
  }, [id, fetchChat])

  const startAvatarPoll = useCallback((characterId: string) => {
    // Snapshot the current avatar URL for this character to detect when it changes
    const participant = chat?.participants.find(p => p.character?.id === characterId)
    setAvatarWatch({
      characterId,
      snapshotAvatarUrl: participant?.character?.avatarUrl ?? null,
      expiresAt: Date.now() + AVATAR_WATCH_TIMEOUT_MS,
    })
  }, [chat?.participants])

  useRealtimeTopic('chats', () => {
    if (avatarWatch) void checkAvatarUpdate(avatarWatch)
  }, id)

  useRealtimeFallbackPoll(
    () => { if (avatarWatch) void checkAvatarUpdate(avatarWatch) },
    AVATAR_POLL_INTERVAL_MS,
    avatarWatch != null,
  )

  useEffect(() => {
    if (!avatarWatch) return
    const timer = setTimeout(
      () => setAvatarWatch(null),
      Math.max(0, avatarWatch.expiresAt - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [avatarWatch])

  const handleRegenerateAvatar = useCallback(async (participantId: string) => {
    const participant = chat?.participants.find(p => p.id === participantId)
    const characterId = participant?.character?.id
    const name = participant?.character?.name || 'Unknown'
    if (!characterId) return
    try {
      await postChatAction(id, 'regenerate-avatar', { characterId })
      showInfoToast(`Avatar regeneration queued for ${name}`, { action: openTasksQueue })
      startAvatarPoll(characterId)
    } catch (err) {
      // The server's sentence when it gave one; a network fault says only this.
      showErrorToast(err instanceof ApiFetchError
        ? apiErrorMessage(err, 'Failed to regenerate avatar')
        : 'Failed to regenerate avatar')
    }
  }, [chat?.participants, id, startAvatarPoll, openTasksQueue])

  // The chat's avatar timeline: each bubble shows its author as they looked
  // when it was written (lib/chat/salon-avatar.ts). Rides the `chats`
  // realtime topic; the interval is only the offline fallback.
  const avatarTimelineRefetch = useRealtimeRefetchInterval(AVATAR_TIMELINE_FALLBACK_POLL_MS)
  const avatarTimelineQuery = useQuery({
    queryKey: queryKeys.chats.avatarTimeline(id),
    queryFn: ({ signal }) =>
      apiFetch<{ data: SalonAvatarSegment[] }>(`/api/v1/chats/${id}?action=avatar-timeline`, { signal }),
    enabled: Boolean(id),
    refetchInterval: avatarTimelineRefetch,
  })
  const avatarTimelineIndex = useMemo(
    () => indexAvatarTimeline(avatarTimelineQuery.data?.data ?? []),
    [avatarTimelineQuery.data],
  )

  // Read off the chat once, so the memo below names exactly what it uses.
  const chatParticipants = chat?.participants
  const offSceneCharacters = chat?.offSceneCharacters
  const chatUser = chat?.user

  // Who each bubble is drawn as: `lib/ui/salon/message-avatar.ts`, which the
  // Angular Salon shares (5.0 port).
  const getMessageAvatar = useCallback((message: Message) => resolveMessageAvatar({
    participants: chatParticipants,
    offSceneCharacters,
    user: chatUser,
    timeline: avatarTimelineIndex,
    nameAt: (participantId, at) => disguises.nameAt(participantId, at),
  }, message), [chatParticipants, offSceneCharacters, chatUser, avatarTimelineIndex, disguises])

  return { handleRegenerateAvatar, getMessageAvatar }
}
