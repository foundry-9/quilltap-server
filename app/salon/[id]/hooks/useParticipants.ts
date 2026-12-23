'use client'

import { useMemo, useCallback } from 'react'
import {
  findUserParticipant,
  isMultiCharacterChat,
  isGroupChat as isGroupChatOf,
} from '@/lib/chat/turn-manager'
import type { Chat, Message } from '@/components/chat/types'
// The projections moved to `lib/ui/salon/participants.ts`, which the Angular Salon shares (5.0 port).
import {
  isAllLLMRoom,
  toCharactersMap,
  toControlledCharacters,
  toLlmCharacters,
  toLlmParticipants,
  toParticipantData,
  toParticipantsAsBase,
} from '@/lib/ui/salon/participants'

interface UseParticipantsParams {
  chat: Chat | null
  messages: Message[]
  impersonatingParticipantIds: string[]
}

export function useParticipants({
  chat,
  messages,
  impersonatingParticipantIds,
}: UseParticipantsParams) {
  // Extract participants once to satisfy React Compiler's dependency inference
  const chatParticipants = chat?.participants ?? null

  // Convert participants to the base type used by turn-manager
  const participantsAsBase = useMemo(() => toParticipantsAsBase(chatParticipants), [chatParticipants])

  const userParticipantId = useMemo(() => {
    if (participantsAsBase.length === 0) return null
    const userParticipant = findUserParticipant(participantsAsBase)
    return userParticipant?.id ?? null
  }, [participantsAsBase])

  const isMultiChar = useMemo(() => {
    if (participantsAsBase.length === 0) return false
    return isMultiCharacterChat(participantsAsBase)
  }, [participantsAsBase])

  const isGroupChat = useMemo(() => isGroupChatOf(participantsAsBase), [participantsAsBase])

  const hasActiveCharacters = useMemo(() => {
    return participantsAsBase.filter(p => p.type === 'CHARACTER' && p.isActive).length > 0
  }, [participantsAsBase])

  const isSingleCharacterChat = useMemo(() => {
    return participantsAsBase.filter(p => p.type === 'CHARACTER' && p.isActive).length === 1
  }, [participantsAsBase])

  // Get non-user-controlled characters for header display
  const llmCharacters = useMemo(() => toLlmCharacters(chatParticipants), [chatParticipants])

  const charactersMap = useMemo(() => toCharactersMap(chatParticipants), [chatParticipants])

  const participantData = useMemo(() => toParticipantData(chatParticipants), [chatParticipants])

  // Characters the user can speak as (for SpeakerSelector)
  const controlledCharacters = useMemo(
    () => toControlledCharacters(participantData, impersonatingParticipantIds),
    [participantData, impersonatingParticipantIds],
  )

  // LLM participants for AllLLMPauseModal
  const llmParticipants = useMemo(
    () => toLlmParticipants(participantData, impersonatingParticipantIds),
    [participantData, impersonatingParticipantIds],
  )

  // Check if this is an all-LLM chat (no user-controlled participants AND no user messages)
  // A chat with USER messages has a human present even without a controlledBy='user' participant
  const isAllLLM = useMemo(() => isAllLLMRoom(participantsAsBase, messages), [participantsAsBase, messages])

  const getParticipantById = useCallback((participantId: string | null | undefined) => {
    if (!participantId || !chatParticipants) return null
    return chatParticipants.find(p => p.id === participantId) ?? null
  }, [chatParticipants])

  // Helper functions to get character from participants
  const getFirstCharacterParticipant = useCallback(() => {
    return chatParticipants?.find(p => p.type === 'CHARACTER' && p.isActive)
  }, [chatParticipants])

  const getFirstUserCharacterParticipant = useCallback(() => {
    return chatParticipants?.find(p => p.controlledBy === 'user' && p.isActive)
  }, [chatParticipants])

  const getFirstCharacter = useCallback(() => getFirstCharacterParticipant()?.character, [getFirstCharacterParticipant])
  const getFirstUserCharacter = useCallback(() => getFirstUserCharacterParticipant()?.character, [getFirstUserCharacterParticipant])

  return {
    participantsAsBase,
    userParticipantId,
    isMultiChar,
    isGroupChat,
    hasActiveCharacters,
    isSingleCharacterChat,
    llmCharacters,
    charactersMap,
    participantData,
    controlledCharacters,
    llmParticipants,
    isAllLLM,
    getParticipantById,
    getFirstCharacterParticipant,
    getFirstUserCharacterParticipant,
    getFirstCharacter,
    getFirstUserCharacter,
  }
}
