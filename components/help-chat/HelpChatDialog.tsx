'use client'

/**
 * HelpChatDialog
 *
 * The main help interface rendered inside a FloatingDialog.
 * Two tabs: "Guide" (browseable documentation) and "Ask" (conversational help chat).
 */

import { useState, useCallback, useEffect, useRef } from 'react'
import { Icon } from '@/components/ui/icon'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { offerCaret } from '@/lib/ui/composer-caret'
import { queryKeys } from '@/lib/query/keys'
import { FloatingDialog } from '@/components/ui/FloatingDialog'
import { useHelpChat } from '@/components/providers/help-chat-provider'
import { HelpChatComposer } from './HelpChatComposer'
import { HelpChatMessageList } from './HelpChatMessageList'
import { HelpEntityPicker, hasParamSegments } from './HelpEntityPicker'
import { useHelpChatStreaming } from './hooks/useHelpChatStreaming'
import { HelpGuideTab } from './HelpGuideTab'
import { getInitialTab, rememberTab, type HelpTab } from '@/lib/help-guide/help-tab'
import { errorSentence } from '@/lib/api/contract/errors'
import { DeleteConfirmPopover } from '@/components/ui/DeleteConfirmPopover'

interface PastChat {
  id: string
  title: string
  updatedAt: string
  participants: Array<{ id: string; name: string; avatarUrl?: string | null }>
  messageCount: number
}

interface ChatMessage {
  id: string
  role: string
  content: string
  participantId?: string | null
  createdAt: string
  provider?: string | null
  modelName?: string | null
}

interface CharacterInfo {
  id: string
  name: string
  avatarUrl: string | null
}

export function HelpChatDialog() {
  const {
    isOpen,
    closeHelpChat,
    currentChatId,
    setCurrentChatId,
    eligibleCharacters,
    selectedCharacterIds,
    toggleCharacter,
    currentPageUrl,
    helpTopicRequest,
    getAskDraft,
    setAskDraft,
  } = useHelpChat()

  // Keep-alive-safe: a help link to a tab-equivalent route (Settings, a
  // character editor, etc.) opens it as a tab in place instead of navigating
  // and tearing the workspace down; other URLs push normally.
  const navigate = useWorkspaceNavigate()
  const composerInputRef = useRef<HTMLTextAreaElement>(null)
  // A failed attempt to start a conversation (#303): the message to show and
  // the question to hand back to the ask-view composer.
  const [createError, setCreateError] = useState<string | null>(null)
  const [askSeed, setAskSeed] = useState<{ text: string; nonce: number } | null>(null)
  const [activeTab, setActiveTab] = useState<HelpTab>(getInitialTab)
  const [pastChats, setPastChats] = useState<PastChat[]>([])
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [deletingChatId, setDeletingChatId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [characterMap, setCharacterMap] = useState<Map<string, CharacterInfo>>(new Map())
  const [participantToCharacter, setParticipantToCharacter] = useState<Map<string, string>>(new Map())
  const [loadingMessages, setLoadingMessages] = useState(false)
  /** URL template pending entity selection, e.g. "/aurora/:id?section=prompts" */
  const [pendingParamUrl, setPendingParamUrl] = useState<string | null>(null)

  // A help button asked for a page (openHelpTopic): show the Guide, where
  // HelpGuideTab opens it. Adjusted during render, not in an effect; a new
  // nonce is a new request, so the same page asked for twice works.
  const [seenTopicNonce, setSeenTopicNonce] = useState<number | null>(null)
  if (helpTopicRequest && helpTopicRequest.nonce !== seenTopicNonce) {
    setSeenTopicNonce(helpTopicRequest.nonce)
    setActiveTab('guide')
  }

  // Persist tab selection to sessionStorage
  useEffect(() => {
    rememberTab(activeTab)
  }, [activeTab])

  const handleTabChange = useCallback((tab: HelpTab) => {
    setActiveTab(tab)
  }, [])

  const handleNavigate = useCallback((url: string) => {
    if (hasParamSegments(url)) {
      setPendingParamUrl(url)
    } else {
      navigate(url)
    }
  }, [navigate])

  const buildParticipantMaps = useCallback((participants: any[]) => {
    const newCharMap = new Map<string, CharacterInfo>()
    const newPtcMap = new Map<string, string>()
    for (const p of participants) {
      const charId = p.character?.id || p.characterId
      const charName = p.character?.name || p.name
      const charAvatar = p.character?.avatarUrl ?? p.avatarUrl ?? null
      if (charId && charName) {
        newCharMap.set(charId, { id: charId, name: charName, avatarUrl: charAvatar })
        newPtcMap.set(p.id, charId)
      }
    }
    setCharacterMap(newCharMap)
    setParticipantToCharacter(newPtcMap)
  }, [])

  const loadMessages = useCallback(async (chatId: string) => {
    setLoadingMessages(true)
    try {
      const res = await fetch(`/api/v1/help-chats/${chatId}/messages`)
      if (res.ok) {
        const data = await res.json()
        setMessages(data.messages || [])

        const chatRes = await fetch(`/api/v1/help-chats/${chatId}`)
        if (chatRes.ok) {
          const chatData = await chatRes.json()
          const chat = chatData.chat
          if (chat?.participants) {
            buildParticipantMaps(chat.participants)
          }
        }
      }
    } catch (error) {
      console.error('Failed to load help chat messages:', error)
    } finally {
      setLoadingMessages(false)
    }
  }, [buildParticipantMaps])

  const handleMessageComplete = useCallback(() => {
    if (currentChatId) {
      loadMessages(currentChatId)
    }
  }, [currentChatId, loadMessages])

  const {
    isStreaming,
    streamingContent,
    streamingParticipantId,
    streamingNavigationLinks,
    suggestedLinks,
    isExecutingTools,
    error: streamError,
    sendMessage,
    stopStreaming,
  } = useHelpChatStreaming({
    chatId: currentChatId,
    onMessageComplete: handleMessageComplete,
  })

  const { data: pastChatsData, refetch: mutatePastChats } = useQuery({
    queryKey: queryKeys.helpChat.pastChats,
    queryFn: ({ signal }) => apiFetch<{ chats: PastChat[] }>('/api/v1/help-chats', { signal }),
    enabled: isOpen && !currentChatId && activeTab === 'ask',
  })

  useEffect(() => {
    if (pastChatsData?.chats) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- past-chats query data is copied into local state that the delete handler also filters
      setPastChats(pastChatsData.chats)
    }
  }, [pastChatsData])

  // Load messages when chat changes
  useEffect(() => {
    if (currentChatId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the selected help chat's messages into local state, which the send handler also appends to optimistically
      loadMessages(currentChatId)
    } else {
      setMessages([])
    }
  }, [currentChatId, loadMessages])

  // The caret goes back to the composer after a reply, once the messages have
  // been read again: until then the box is disabled, and would not take it.
  const composerDisabled = isStreaming || loadingMessages
  const caretOwedRef = useRef(false)
  useEffect(() => {
    if (isStreaming) caretOwedRef.current = true
    if (composerDisabled || !caretOwedRef.current) return
    const timer = setTimeout(() => {
      caretOwedRef.current = false
      offerCaret(composerInputRef.current, '.qt-help-composer', { preventScroll: true })
    }, 100)
    return () => clearTimeout(timer)
  }, [isStreaming, composerDisabled])

  const handleCreateChat = useCallback(async (question: string) => {
    const eligible = eligibleCharacters.filter(c => c.hasToolCapableProfile)
    const charIds = selectedCharacterIds.filter(id => eligible.some(c => c.id === id))
    if (charIds.length === 0 && eligible.length > 0) {
      charIds.push(eligible[0].id)
    }
    const fail = (message: string) => {
      setCreateError(message)
      setAskSeed({ text: question, nonce: Date.now() })
    }
    if (charIds.length === 0) {
      fail('No character with a tool-capable connection profile is available to answer.')
      return
    }

    try {
      const res = await fetch('/api/v1/help-chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterIds: charIds,
          pageUrl: currentPageUrl,
        }),
      })

      if (!res.ok) {
        let serverMessage: string | null = null
        try {
          const info = await res.json()
          serverMessage = errorSentence(info) ?? null
        } catch {
          // No parseable body; the fallback wording is used.
        }
        fail(serverMessage ?? 'Could not start the conversation. Please try again.')
        return
      }

      const data = await res.json()
      const chatId = data.chat?.id
      if (!chatId) {
        fail('Could not start the conversation. Please try again.')
        return
      }
      setCurrentChatId(chatId)

      if (data.chat?.participants) {
        buildParticipantMaps(data.chat.participants)
      }

      sendMessage(question, chatId)
    } catch (error) {
      console.error('Failed to create help chat:', error)
      fail('Could not start the conversation. Please try again.')
    }
  }, [eligibleCharacters, selectedCharacterIds, currentPageUrl, setCurrentChatId, sendMessage, buildParticipantMaps])

  const handleSend = useCallback((content: string) => {
    setCreateError(null)
    if (!currentChatId) {
      // The ask view shows no transcript; the question stays in the composer
      // seed until the conversation exists (or comes back if creation fails).
      handleCreateChat(content)
      return
    }
    const optimisticMessage: ChatMessage = {
      id: `optimistic-${Date.now()}`,
      role: 'USER',
      content,
      createdAt: new Date().toISOString(),
    }
    setMessages(prev => [...prev, optimisticMessage])
    sendMessage(content)
  }, [currentChatId, sendMessage, handleCreateChat])

  // Leaving a conversation ends any reply still streaming into it, so its text
  // and disabled composer never follow the author into the next one (#303).
  const handleSelectPastChat = useCallback((chatId: string) => {
    stopStreaming()
    setCreateError(null)
    setCurrentChatId(chatId)
  }, [setCurrentChatId, stopStreaming])

  const handleNewChat = useCallback(() => {
    stopStreaming()
    setCreateError(null)
    setCurrentChatId(null)
    setMessages([])
  }, [setCurrentChatId, stopStreaming])

  const handleDeleteChat = useCallback(async (chatId: string) => {
    setDeletingChatId(chatId)
    try {
      const res = await fetch(`/api/v1/help-chats/${chatId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(`Delete failed with status ${res.status}`)
      setPastChats(prev => prev.filter(c => c.id !== chatId))
      await mutatePastChats()
      if (currentChatId === chatId) {
        setCurrentChatId(null)
        setMessages([])
      }
    } catch (error) {
      console.error('Failed to delete help chat:', error)
    } finally {
      setDeletingChatId(null)
      setDeleteConfirmId(null)
    }
  }, [currentChatId, setCurrentChatId, mutatePastChats])

  return (
    <FloatingDialog
      isOpen={isOpen}
      onClose={closeHelpChat}
      title="Help"
      minWidth={480}
      minHeight={400}
      initialGeometry={{ width: 560 }}
      headerActions={
        activeTab === 'ask' && currentChatId ? (
          <button
            type="button"
            onClick={handleNewChat}
            className="p-1 rounded qt-hover-accent qt-text-secondary transition-colors"
            title="New help chat"
          >
            <Icon name="plus" className="w-4 h-4" />
          </button>
        ) : undefined
      }
    >
      {/* Entity picker overlay for parameterised URLs */}
      {pendingParamUrl && (
        <HelpEntityPicker
          urlTemplate={pendingParamUrl}
          onSelect={(resolvedUrl) => {
            setPendingParamUrl(null)
            navigate(resolvedUrl)
          }}
          onCancel={() => setPendingParamUrl(null)}
        />
      )}

      {/* Tab bar */}
      <div className="flex-shrink-0 px-3 pt-2" role="tablist" aria-label="Help tabs">
        <div className="qt-tab-group">
          <button
            type="button"
            role="tab"
            id="help-tab-guide"
            aria-controls="help-panel-guide"
            aria-selected={activeTab === 'guide'}
            className={`qt-tab ${activeTab === 'guide' ? 'qt-tab-active' : ''}`}
            onClick={() => handleTabChange('guide')}
          >
            Guide
          </button>
          <button
            type="button"
            role="tab"
            id="help-tab-ask"
            aria-controls="help-panel-ask"
            aria-selected={activeTab === 'ask'}
            className={`qt-tab ${activeTab === 'ask' ? 'qt-tab-active' : ''}`}
            onClick={() => handleTabChange('ask')}
          >
            Ask
          </button>
        </div>
        <div className="qt-tab-divider" />
      </div>

      {/* Tab content. Both panels stay mounted while the dialog is open, so
          switching tabs (or a help button sending the dialog to the Guide)
          never throws away a question typed in the Ask composer or the page
          being read in the Guide. */}
      <div
        className="flex-1 min-h-0"
        role="tabpanel"
        id="help-panel-guide"
        aria-labelledby="help-tab-guide"
        hidden={activeTab !== 'guide'}
      >
        <HelpGuideTab />
      </div>
      <div
        className="flex-1 min-h-0"
        role="tabpanel"
        id="help-panel-ask"
        aria-labelledby="help-tab-ask"
        hidden={activeTab !== 'ask'}
      >
        {/* Ask tab: existing chat interface */}
        {!currentChatId ? (
          /* Launcher view */
          <div className="flex flex-col h-full">
            {/* Character selection */}
            <div className="p-3 border-b qt-border-default">
              <div className="qt-help-section-label">Help Characters</div>
              <div className="flex flex-wrap gap-2">
                {eligibleCharacters.filter(c => c.hasToolCapableProfile).map(char => {
                  const isSelected = selectedCharacterIds.includes(char.id)
                  return (
                    <button
                      key={char.id}
                      type="button"
                      onClick={() => toggleCharacter(char.id)}
                      className="qt-help-char-pill"
                      data-selected={isSelected}
                      title={char.name}
                    >
                      <div className="w-5 h-5 rounded-full qt-bg-muted overflow-hidden flex-shrink-0">
                        {char.avatarUrl ? (
                          <img src={char.avatarUrl} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span className="flex items-center justify-center w-full h-full qt-text-xs">
                            {char.name[0]}
                          </span>
                        )}
                      </div>
                      {char.name}
                    </button>
                  )
                })}
                {eligibleCharacters.filter(c => c.hasToolCapableProfile).length === 0 && (
                  <div className="text-xs qt-text-secondary">
                    No eligible help characters. Enable help tools on a character with a tool-capable connection profile.
                  </div>
                )}
              </div>
            </div>

            {/* Past chats */}
            <div className="flex-1 overflow-y-auto">
              {pastChats.length > 0 && (
                <div className="p-3">
                  <div className="qt-help-section-label">Recent Help Chats</div>
                  <div className="flex flex-col gap-1">
                    {pastChats.map(chat => (
                      <div
                        key={chat.id}
                        className="qt-help-past-chat"
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectPastChat(chat.id)}
                          className="flex-1 text-left truncate text-sm"
                        >
                          {chat.title || 'Untitled'}
                        </button>
                        <span className="text-xs qt-text-secondary">
                          {chat.messageCount}
                        </span>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeleteConfirmId(prev => (prev === chat.id ? null : chat.id))
                            }}
                            className="qt-button-icon qt-button-ghost qt-text-secondary hover:qt-text-destructive"
                            aria-label={`Delete conversation ${chat.title || 'Untitled'}`}
                            aria-expanded={deleteConfirmId === chat.id}
                            aria-controls={`delete-help-chat-${chat.id}`}
                          >
                            <Icon name="trash" className="w-3.5 h-3.5" />
                          </button>
                          <DeleteConfirmPopover
                            id={`delete-help-chat-${chat.id}`}
                            align="end"
                            isOpen={deleteConfirmId === chat.id}
                            onCancel={() => setDeleteConfirmId(null)}
                            onConfirm={() => void handleDeleteChat(chat.id)}
                            message="Delete this conversation?"
                            confirmLabel="Delete conversation"
                            isDeleting={deletingChatId === chat.id}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Question input */}
            <HelpChatComposer
              onSend={handleSend}
              disabled={eligibleCharacters.filter(c => c.hasToolCapableProfile).length === 0}
              placeholder="What would you like help with?"
              seed={askSeed}
              initialText={getAskDraft()}
              onTextChange={setAskDraft}
            />
            {createError && (
              <div className="qt-help-error" role="alert">
                {createError}
              </div>
            )}
          </div>
        ) : (
          /* Chat view */
          <div className="flex flex-col h-full">
            {streamError && (
              <div className="qt-help-error">
                {streamError}
              </div>
            )}

            <HelpChatMessageList
              messages={messages}
              characterMap={characterMap}
              participantToCharacter={participantToCharacter}
              streamingContent={streamingContent}
              streamingParticipantId={streamingParticipantId}
              isStreaming={isStreaming}
              isExecutingTools={isExecutingTools}
              navigationLinks={streamingNavigationLinks}
              suggestedLinks={suggestedLinks}
              onNavigate={handleNavigate}
            />

            <HelpChatComposer
              onSend={handleSend}
              disabled={composerDisabled}
              inputRef={composerInputRef}
              initialText={getAskDraft()}
              onTextChange={setAskDraft}
            />
          </div>
        )}
      </div>
    </FloatingDialog>
  )
}
