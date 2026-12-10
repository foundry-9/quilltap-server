'use client'

import { useEffect, useRef, useState } from 'react'
import { useChatSettingsMutation } from '@/hooks/useChatSettingsMutation'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import type { Message, MemoryCascadeAction, ChatSettings } from '../types'
import type { ComposerEditorHandle } from '@/components/chat/lexical/types'
import { apiFetch } from '@/lib/query/fetcher'
import type { MessageEditImpact } from '@/lib/schemas/message-edit-impact.types'
import type { SwipeState } from './useChatData'

/** The open editor's impact check: in flight, answered, or failed. */
export interface EditImpactState {
  messageId: string
  status: 'loading' | 'ready' | 'error'
  impact: MessageEditImpact | null
}

/** Info returned when delete requires memory cascade confirmation */
export interface MemoryCascadeConfirmation {
  messageId: string
  memoryCount: number
  isSwipeGroup: boolean
  /** How many variants the swipe group holds (all go with the delete). */
  swipeCount?: number
}

export function useMessageActions(
  messages: Message[],
  setMessages: (value: Message[] | ((prev: Message[]) => Message[])) => void,
  setEditingMessageId: (id: string | null) => void,
  setEditContent: (content: string) => void,
  setViewSourceMessageIds: (value: Set<string> | ((prev: Set<string>) => Set<string>)) => void,
  editingMessageId: string | null,
  editContent: string,
  viewSourceMessageIds: Set<string>,
  setInput: (value: string) => void,
  setAttachedFiles: (value: any[] | ((prev: any[]) => any[])) => void,
  inputRef: React.RefObject<ComposerEditorHandle | null>,
  messagesEndRef: React.RefObject<HTMLDivElement>,
  chatSettings?: ChatSettings | null,
  /** The transcript's swipe groups: a delete takes every swipe in its group. */
  swipeStates?: Record<string, SwipeState>,
) {
  const { save: saveChatSettings } = useChatSettingsMutation()
  // The actions are handed to memoised rows that keep whichever closure they
  // last rendered with, so every read of the transcript goes through this ref
  // and every write is a functional update. A row's stale closure writing back
  // the array it closed over is how one swipe or delete undid another (#264).
  const messagesRef = useRef(messages)
  useEffect(() => {
    messagesRef.current = messages
  }, [messages])
  // Same reason: the delete confirm counts the group's swipes from this ref.
  const swipeStatesRef = useRef(swipeStates)
  useEffect(() => {
    swipeStatesRef.current = swipeStates
  }, [swipeStates])
  // State for memory cascade dialog
  const [memoryCascadeConfirmation, setMemoryCascadeConfirmation] = useState<MemoryCascadeConfirmation | null>(null)
  // What editing the open line would disturb (fetched when the editor opens),
  // and whether to regenerate the memories its old text formed.
  const [editImpact, setEditImpact] = useState<EditImpactState | null>(null)
  const [regenerateMemoriesOnSave, setRegenerateMemoriesOnSave] = useState(true)

  const startEdit = (message: Message) => {
    setEditingMessageId(message.id)
    setEditContent(message.content)
    setRegenerateMemoriesOnSave(true)
    setEditImpact({ messageId: message.id, status: 'loading', impact: null })
    // Any line may be edited; ask what a model has already made of it.
    apiFetch<{ impact: MessageEditImpact }>(`/api/v1/messages/${message.id}?action=edit-impact`)
      .then(({ impact }) => {
        setEditImpact(prev => (prev?.messageId === message.id ? { messageId: message.id, status: 'ready', impact } : prev))
      })
      .catch(() => {
        // The edit still works; we just cannot say what it disturbs.
        setEditImpact(prev => (prev?.messageId === message.id ? { messageId: message.id, status: 'error', impact: null } : prev))
      })
  }

  const cancelEdit = () => {
    setEditingMessageId(null)
    setEditContent('')
    setEditImpact(null)
  }

  const saveEdit = async (messageId: string) => {
    const impact = editImpact?.messageId === messageId ? editImpact.impact : null
    const regenerateMemories = !!impact?.canRegenerateMemories && regenerateMemoriesOnSave
    try {
      const res = await fetch(`/api/v1/messages/${messageId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: editContent, regenerateMemories }),
      })

      if (!res.ok) throw new Error('Failed to update message')

      const updated = await res.json()
      // The endpoint returns { message: <event> }; fall back to what we sent.
      const newContent: string = updated?.message?.content ?? editContent
      // The pre-rendered HTML was rendered from the old text; drop it so the
      // row renders what was just written.
      setMessages(prev => prev.map(m => m.id === messageId ? { ...m, content: newContent, renderedHtml: null } : m))
      setEditingMessageId(null)
      setEditContent('')
      setEditImpact(null)

      if (regenerateMemories) {
        if (updated?.memoryRegenerateFailed) {
          showErrorToast('Saved, but the memories could not be regenerated')
        } else if (updated?.memoryJobId) {
          const retired: number = updated?.memoriesRetired ?? 0
          showSuccessToast(
            `Saved. ${retired} ${retired === 1 ? 'memory' : 'memories'} retired; fresh ones are being drawn from the new text.`
          )
        }
      }
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : 'Failed to update message')
    }
  }

  /**
   * Complete the message deletion with a specific memory action
   */
  const completeDeleteWithMemoryAction = async (
    messageId: string,
    memoryAction: MemoryCascadeAction
  ) => {
    // Find the index of the message being deleted to determine scroll target
    const current = messagesRef.current
    const messageIndex = current.findIndex(m => m.id === messageId)
    const nextMessage = messageIndex >= 0 && messageIndex < current.length - 1
      ? current[messageIndex + 1]
      : null

    try {
      const res = await fetch(
        `/api/v1/messages/${messageId}?memoryAction=${memoryAction}&skipConfirmation=true`,
        { method: 'DELETE' }
      )

      if (!res.ok) throw new Error('Failed to delete message')

      const result = await res.json()

      // Remove message from display (handle swipe groups too)
      setMessages(prev => withoutDeleted(prev, messageId))

      // Show success message if memories were deleted
      if (result.memoriesDeleted > 0) {
        showSuccessToast(`Deleted message and ${result.memoriesDeleted} ${result.memoriesDeleted === 1 ? 'memory' : 'memories'}`)
      }

      // Scroll to next message or bottom after deletion
      setTimeout(() => {
        if (nextMessage) {
          const nextMessageElement = document.getElementById(`message-${nextMessage.id}`)
          if (nextMessageElement) {
            nextMessageElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        } else {
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
        }
      }, 100)
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : 'Failed to delete message')
    }
  }

  /**
   * Handle memory cascade confirmation dialog result
   */
  const handleMemoryCascadeConfirm = async (
    action: MemoryCascadeAction,
    rememberChoice: boolean
  ) => {
    if (!memoryCascadeConfirmation) return

    // If user wants to remember, update settings. The one settings writer
    // publishes the remembered choice to the shared query, so "don't ask me
    // again" holds for the next dialog too (bug 134, write side). A failed
    // save never blocks the deletion.
    if (rememberChoice) {
      await saveChatSettings({
        memoryCascadePreferences: {
          onMessageDelete: action,
          onSwipeRegenerate: chatSettings?.memoryCascadePreferences?.onSwipeRegenerate || 'DELETE_MEMORIES',
        },
      })
    }

    // Complete the deletion with the chosen action
    await completeDeleteWithMemoryAction(memoryCascadeConfirmation.messageId, action)

    // Close the dialog
    setMemoryCascadeConfirmation(null)
  }

  /**
   * Cancel the memory cascade dialog
   */
  const cancelMemoryCascadeConfirmation = () => {
    setMemoryCascadeConfirmation(null)
  }

  /** How many swipes the line's group holds; 1 for a line with no group. */
  const swipeCountOf = (messageId: string): number => {
    const groupId = messagesRef.current.find(m => m.id === messageId)?.swipeGroupId
    return (groupId && swipeStatesRef.current?.[groupId]?.total) || 1
  }

  const deleteMessage = async (messageId: string) => {
    // First confirm they want to delete. The server deletes the whole swipe
    // group, so the button says how many go (S13.P3).
    const swipeCount = swipeCountOf(messageId)
    if (!(await showConfirmation({
      body: swipeCount > 1
        ? `Strike this message from the record, and every swipe in its group with it: all ${swipeCount} go together. It cannot be undone.`
        : 'Strike this message from the record? It cannot be undone.',
      confirmLabel: swipeCount > 1 ? `Delete all ${swipeCount} swipes` : 'Delete message',
      tone: 'danger',
    }))) return

    // Get the user's default cascade preference
    const defaultAction = chatSettings?.memoryCascadePreferences?.onMessageDelete || 'ASK_EVERY_TIME'

    // Find the index of the message being deleted to determine scroll target
    const current = messagesRef.current
    const messageIndex = current.findIndex(m => m.id === messageId)
    const nextMessage = messageIndex >= 0 && messageIndex < current.length - 1
      ? current[messageIndex + 1]
      : null

    try {
      // If user has a saved preference (not ASK_EVERY_TIME), use it directly
      if (defaultAction !== 'ASK_EVERY_TIME') {
        await completeDeleteWithMemoryAction(messageId, defaultAction)
        return
      }

      // Otherwise, check if there are memories first
      const res = await fetch(`/api/v1/messages/${messageId}`, {
        method: 'DELETE',
      })

      const result = await res.json()

      // If confirmation is required (memories exist), show the dialog
      if (result.requiresConfirmation) {
        setMemoryCascadeConfirmation({
          messageId,
          memoryCount: result.memoryCount,
          isSwipeGroup: result.isSwipeGroup,
          swipeCount: Array.isArray(result.messageIds) ? result.messageIds.length : undefined,
        })
        return
      }

      // No memories - just delete
      if (!res.ok) throw new Error('Failed to delete message')

      // Remove message from display
      setMessages(prev => withoutDeleted(prev, messageId))

      // Scroll to next message or bottom after deletion
      setTimeout(() => {
        if (nextMessage) {
          const nextMessageElement = document.getElementById(`message-${nextMessage.id}`)
          if (nextMessageElement) {
            nextMessageElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        } else {
          // No next message, scroll to bottom
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
        }
      }, 100)
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : 'Failed to delete message')
    }
  }

  // Check if a user message can be resent. Resolves the message by id (not by
  // a positional index), since the rendered list is whisper-filtered and has
  // tool rows folded into assistant bubbles, so render indices diverge from
  // this full `messages` array.
  const canResendMessage = (messageId: string): boolean => {
    const messageIndex = messages.findIndex(m => m.id === messageId)
    const message = messages[messageIndex]
    if (!message || message.role !== 'USER') return false

    const messagesAfter = messages.slice(messageIndex + 1)
    if (messagesAfter.length === 0) return true

    for (const msg of messagesAfter) {
      if (msg.role === 'TOOL') continue
      if (msg.role === 'ASSISTANT' && msg.content && msg.content.trim().length > 0) {
        return false
      }
      if (msg.role === 'USER') {
        return false
      }
    }

    return true
  }

  // Strip [Attached: ...] from message content for display
  const getDisplayContent = (content: string) => {
    return content.replace(/\n?\[Attached: [^\]]+\]$/, '').trim()
  }

  // Resend a user message: delete blank responses after it, delete the message, then resend
  const resendMessage = async (message: Message) => {
    // Extract the original content (strip [Attached: ...] suffix)
    const originalContent = getDisplayContent(message.content)
    const originalAttachments = message.attachments || []

    // Find the index of this message
    const current = messagesRef.current
    const messageIndex = current.findIndex(m => m.id === message.id)
    if (messageIndex === -1) return

    // Delete blank assistant messages after this one (from the server)
    const messagesAfter = current.slice(messageIndex + 1)
    for (const msg of messagesAfter) {
      if (msg.role === 'ASSISTANT' && (!msg.content || msg.content.trim().length === 0)) {
        try {
          await fetch(`/api/v1/messages/${msg.id}`, { method: 'DELETE' })
        } catch {
          // Ignore errors deleting blank messages
        }
      }
    }

    // Delete the original user message from server
    try {
      const deleteRes = await fetch(`/api/v1/messages/${message.id}`, { method: 'DELETE' })
      if (!deleteRes.ok) {
        throw new Error('Failed to delete original message')
      }
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : 'Failed to resend message')
      return
    }

    // Remove the message and any blank messages after it from the UI
    setMessages(prev => {
      const idx = prev.findIndex(m => m.id === message.id)
      if (idx === -1) return prev
      return prev.slice(0, idx)
    })

    // Set up the input and attachments for resending
    setInput(originalContent)

    if (originalAttachments.length > 0) {
      setAttachedFiles(originalAttachments.map(a => ({
        id: a.id,
        filename: a.filename,
        filepath: a.filepath,
        mimeType: a.mimeType,
        size: 0,
        url: a.filepath.startsWith('/') ? a.filepath : `/${a.filepath}`,
      })))
    }

    // Focus the input
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus()
      }
    }, 100)

    showSuccessToast('Message restored to input. Press Enter to resend.')
  }

  const copyMessageContent = async (content: string) => {
    // Only claim success once the clipboard has taken it (#306).
    try {
      await navigator.clipboard.writeText(content)
      showSuccessToast('Message copied to clipboard!')
    } catch (err) {
      console.warn('[Salon] Clipboard write refused', err)
      showErrorToast('The message could not be copied to the clipboard.')
    }
  }

  const toggleSourceView = (messageId: string) => {
    setViewSourceMessageIds(prev => {
      const newSet = new Set(prev)
      if (newSet.has(messageId)) {
        newSet.delete(messageId)
      } else {
        newSet.add(messageId)
      }
      return newSet
    })
  }

  return {
    startEdit,
    cancelEdit,
    saveEdit,
    editImpact,
    regenerateMemoriesOnSave,
    setRegenerateMemoriesOnSave,
    deleteMessage,
    canResendMessage,
    resendMessage,
    copyMessageContent,
    toggleSourceView,
    getDisplayContent,
    // Memory cascade dialog state and handlers
    memoryCascadeConfirmation,
    handleMemoryCascadeConfirm,
    cancelMemoryCascadeConfirmation,
  }
}

/** The transcript without a deleted line — and its whole swipe group, if it had one. */
function withoutDeleted(messages: Message[], messageId: string): Message[] {
  const doomed = messages.find(m => m.id === messageId)
  if (doomed?.swipeGroupId) {
    return messages.filter(m => m.swipeGroupId !== doomed.swipeGroupId)
  }
  return messages.filter(m => m.id !== messageId)
}
