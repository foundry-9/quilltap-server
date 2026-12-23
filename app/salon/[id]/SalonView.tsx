'use client'

import { useEffect, useState, useRef, useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import ChatSidebar from '@/components/chat/ChatSidebar'
import { StorytellerBoard, withBid, type StorytellerRoundResponse } from '@/components/chat/StorytellerBoard'
import type { StorytellerStreamEvent } from './hooks/useSSEStreaming'
import type { AvatarImageSource } from '@/components/ui/Avatar'
import SpeakerSelector from '@/components/chat/SpeakerSelector'
import { showSuccessToast, showErrorToast, showInfoToast } from '@/lib/toast'
import { ChatCostSummary } from '@/components/chat/ChatCostSummary'
import { useAvatarDisplay } from '@/hooks/useAvatarDisplay'
import { useStoryBackground } from '@/hooks/useStoryBackground'
import { ChatActionsProvider, type ChatActions } from '@/components/providers/chat-context'
import { DisguiseOverlayProvider } from '@/components/disguises/disguise-overlay-context'
import { DisguiseDialog } from '@/components/disguises/DisguiseDialog'
import { DISGUISE_RUN_IN_PROGRESS_MESSAGE } from '@/lib/hooks/use-wear-disguise'
import { disguisedFace, useDisguiseLedger, withDisguisedFace } from '@/lib/hooks/use-disguise-ledger'
import { useQuickHide } from '@/components/providers/quick-hide-provider'
import { usePageToolbar } from '@/components/providers/page-toolbar-provider'
import { ImagesHiddenProvider } from '@/components/quick-hide/images-hidden-context'
import {
  getConciergeProvenance,
  getConciergeReason,
  getConciergeState,
  shouldShowDangerStyling,
} from '@/lib/concierge/chat-override'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import {
  CONCIERGE_STATE_PRESENTATION,
  conciergeToneSuffix,
  describeConciergeState,
} from '@/lib/services/dangerous-content/concierge-state-presentation'
import { Tooltip } from '@/components/ui/Tooltip'
import { ConciergeTooltipBody } from '@/components/chat/ConciergeMark'
import {
  type TurnState,
  type TurnSelectionResult,
  createInitialTurnState,
  calculateTurnStateFromHistory,
  selectNextSpeaker,
  isAllLLMChat,
  computeSkipEligibility,
  qualifiesForTurnSkipping,
  isUserDrivenSeat,
  findActiveUserParticipant,
  resolveFloorSeatId,
} from '@/lib/chat/turn-manager'
import type { ChatParticipantBase, Character } from '@/lib/schemas/types'
import type { RenderingPattern, DialogueDetection, NarrationDelimiters, RoleplayTemplate } from '@/lib/schemas/template.types'
import { generateTemplateRenderingPatterns } from '@/lib/chat/annotations'
import { useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import { isProseTemplate } from '@/lib/punctuation-lint/prose-mode'
import { characterAvatarSrc } from '@/lib/characters/avatar-src'

// Import extracted hooks
import {
  useChatData,
  useChatGallery,
  useTurnManagement,
  useMessageActions,
  useRegeneration,
  useConciergeRetry,
  useFileAttachments,
  useAutoScroll,
  useModalState,
  useDraftPersistence,
  useMemoryActions,
  useSummaryActions,
  useLLMLogs,
  useParticipants,
  useImpersonation,
  useImpersonationVoice,
  useChatControls,
  useSSEStreaming,
  type SwipeState,
} from './hooks'
import type { Chat, Message, PendingToolResult, CharacterData } from '@/components/chat/types'
import { groupToolMessagesIntoAssistants } from './group-tool-messages'
import { retryUncensoredTurnUrl, type ConciergeRetryHandlers } from './concierge-retry'
import { toTurnEvents } from './turn-events'
import { appendMessageOnce } from './hooks/useSSEStreaming'
import { useSalonAvatars } from './hooks/useSalonAvatars'
import { useMessageReveal } from './hooks/useMessageReveal'
import { useRoomRunControls } from './hooks/useRoomRunControls'
import { continueAllLLMRoom } from './hooks/all-llm-pause-actions'
import { buildBoardRenderItems, buildRenderItems, insertGreenRoomItems } from './announcement-render-items'
import { useCallBoard } from './hooks/useCallBoard'
import { isOffSceneMentionIntroduction } from '@/lib/services/host-notifications/off-scene-kinds'
import { isMessageVisibleToOperator } from './whisper-visibility'
import { resolveComposerSubmitText, resolveComposerHasContent } from './composer-source-mode'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import { useWorkspaceTabId } from '@/components/workspace/workspace-tab-context'
import { useTabTitle } from '@/components/workspace/useTabTitle'
import { entityTabTitle } from '@/lib/workspace/tab-meta'
import { salonOwnsKeyboard } from './salon-keyboard'
import { useShortcut, useMacKeyboard } from '@/lib/keyboard/use-shortcut'
import { shortcutLabel } from '@/lib/keyboard/shortcuts'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'
import { OVERLAY_TOGGLE_ATTRIBUTE } from '@/components/chat/sidebar-overlay-dismiss'
import type { ComposerEditorHandle } from '@/components/chat/lexical/types'
import {
  ChatComposer,
  SeatlessComposerNotice,
  AutonomousRoomComposerNotice,
  VirtualizedMessageList,
  ChatModals,
} from './components'
import LLMInspectorPanel from '@/components/chat/LLMInspectorPanel'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { GreenRoomPanel } from './components/GreenRoomPanel'
import { AgentRunLog } from '@/components/agent-stream/AgentRunLog'
import { useGreenRoom } from './hooks/useGreenRoom'
import { MergeConversationModal } from '@/components/chat/MergeConversationModal'
import { EditEnclaveModal } from '@/components/new-chat/EditEnclaveModal'
import { WhisperDialog } from '@/components/chat/WhisperDialog'
import { SalonModePanes } from './components/SalonModePanes'
import { useReportWorkspaceBackdrop } from '@/components/workspace/workspace-backdrop'
import { DocumentPaneBinding } from './components/DocumentPaneBinding'
import DocumentPickerModal from '@/components/chat/DocumentPickerModal'
import SaveImageDialog from '@/components/chat/SaveImageDialog'
import { TerminalPane } from './components/TerminalPane'
import TerminalSessionPicker from './components/TerminalSessionPicker'
import { useDocumentMode, type DocFocusTarget } from '@/components/chat/hooks/useDocumentMode'
import { useTerminalMode, TerminalModeContext } from '@/components/chat/hooks/useTerminalMode'
import { Icon } from '@/components/ui/icon'
import { ChatHeaderBreadcrumb } from '@/components/chat/ChatHeaderBreadcrumb'
import { ReplyAnnouncer } from '@/components/chat/ReplyAnnouncer'
import { resolveChatSetting } from '@/lib/settings/chat-ladder'
import { getErrorMessage } from '@/lib/error-utils'
import { useSceneCloses, type SceneCloseView } from '@/lib/hooks/use-scene-closes'
import { SceneCloseProvider } from '@/components/chat/scene-close/scene-close-context'
import { showConfirmation } from '@/lib/alert'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { clientUuid } from '@/lib/utils/client-uuid'

export interface SalonViewProps {
  /** The conversation this Salon tab renders. */
  chatId: string
  /**
   * A message to open scrolled to — the legacy `/salon/<id>?msg=` route's
   * `msg`. Inside the workspace the same request arrives through
   * `requestMessageReveal` instead.
   */
  revealMessageId?: string
}

export function SalonView({ chatId, revealMessageId }: SalonViewProps) {
  // Keep the internal name `id` (used pervasively below) bound to the prop so
  // the streaming hooks and the ~1700 lines that follow are untouched.
  const id = chatId
  useAvatarDisplay()

  // --- Core data hook ---
  const chatDataHook = useChatData(id)
  const { chat, messages, loading, error, swipeStates, chatMemoryCount } = chatDataHook
  // #173: a refresh that fails while the chat is on screen is news, not a
  // dead end — say so once and keep the room up; the next read clears it.
  const hasChat = chat !== null
  useEffect(() => {
    if (error && hasChat) showErrorToast(`The chat could not be refreshed: ${error}`)
  }, [error, hasChat])
  const { setChat, setMessages, selectSwipeVariant, stepSwipe } = chatDataHook
  const { fetchChat, refreshTranscript, clearProvisionalMessages, fetchChatMemoryCount } = chatDataHook

  // --- Chat settings ---
  // Every settings read in this component goes through the TanStack query, and
  // never through a fetch of its own. The workspace renders a Salon tab once and
  // hides it with `display: none`, so a mounted chat can outlive a dozen visits
  // to the Settings tab; a value read at mount would be a snapshot of whenever
  // the tab was opened. Saving a dial writes this key through `setQueryData`
  // and invalidates it, which TanStack delivers to every mounted observer —
  // a hidden tab included — so an open chat follows the change live (bug 134).
  const { data: chatSettings } = useChatSettingsQuery()

  // --- The chat gallery ---
  // One read backs both the sidebar's `Gallery (N)` and the grid the modal
  // draws. It rides the `chats` realtime topic, so a Lantern backdrop or an
  // Aurora repaint landing from a background job updates the number with no
  // poll; `invalidateChatGallery` is for the images this client itself put in
  // the conversation, which the server has no hint to publish for.
  const { total: chatGalleryTotal, invalidate: invalidateChatGallery } = useChatGallery(id)

  // --- Story background ---
  // When the backdrop URL changes (active regeneration poll or a passive query refetch), refresh
  // the chat so any Lantern announcement posted alongside the new backdrop lands in the UI without
  // requiring the user to leave and return.
  const {
    backgroundUrl: storyBackgroundUrl,
    backgroundFileId: storyBackgroundFileId,
    backgroundFilename: storyBackgroundFilename,
    startPolling: startBackgroundPolling,
  } = useStoryBackground(
    id,
    chat?.projectId,
    chatSettings?.storyBackgroundsSettings?.enabled ?? false,
    () => { void fetchChat() }
  )

  // Quick-hide "Salon Images" withholds the backdrop along with every other
  // image in the room; the URL is still tracked so it returns on un-hide.
  const { hideSalonImages } = useQuickHide()
  const visibleStoryBackgroundUrl = hideSalonImages ? null : storyBackgroundUrl

  // In the workspace, surrender the story background to the single arbitrated
  // workspace backdrop — a conversation's background always wins (no-op outside
  // the workspace).
  useReportWorkspaceBackdrop(visibleStoryBackgroundUrl || null, true)

  // --- UI state that stays in page ---
  // `input` is the EXTERNAL composer value (draft restore / resend / post-send
  // clear / source-mode textarea), NOT a per-keystroke mirror — the Lexical
  // editor owns the live text. `hasComposerContent` is the lightweight Send-
  // button signal. Decoupling these is what stops every keystroke from
  // re-rendering the whole Salon page. See setInput / handleComposerContentChange.
  const [input, setInputState] = useState('')
  const [hasComposerContent, setHasComposerContent] = useState(false)
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const [viewSourceMessageIds, setViewSourceMessageIds] = useState<Set<string>>(new Set())
  const [expandedSystemMessageIds, setExpandedSystemMessageIds] = useState<Set<string>>(new Set())
  const toggleSystemMessageExpanded = useCallback((messageId: string) => {
    setExpandedSystemMessageIds(prev => {
      const next = new Set(prev)
      if (next.has(messageId)) {
        next.delete(messageId)
      } else {
        next.add(messageId)
      }
      return next
    })
  }, [])
  const [turnState, setTurnState] = useState<TurnState>(createInitialTurnState())
  const [turnSelectionResult, setTurnSelectionResult] = useState<TurnSelectionResult | null>(null)
  const [respondingParticipantId, setRespondingParticipantId] = useState<string | null>(null)
  const [isPaused, setIsPaused] = useState(false)
  const [pendingToolResults, setPendingToolResults] = useState<PendingToolResult[]>([])
  const [showAllWhispers, setShowAllWhispers] = useState(false)
  const [whisperTarget, setWhisperTarget] = useState<{ participantId: string; name: string } | null>(null)
  // The seat whose face "A Change of Face" is changing, or null.
  const [disguiseTargetId, setDisguiseTargetId] = useState<string | null>(null)
  const [saveImageTarget, setSaveImageTarget] = useState<{ messageId: string; attachmentId: string } | null>(null)

  // --- Refs ---
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<ComposerEditorHandle>(null)
  const hasRestoredTurnStateRef = useRef<boolean>(false)
  const triggerContinueModeRef = useRef<(participantId: string, nudge?: boolean) => Promise<void>>(async () => {})
  const wasGeneratingRef = useRef(false)
  const streamingRef = useRef(false)

  // --- Composer input decoupling ---
  // `setInput` is the external/seed writer (draft restore, resend, source-mode,
  // clear); it updates the content-presence flag too. It is NOT called on every
  // keystroke — the editor reports presence via handleComposerContentChange.
  const setInput = useCallback((value: string) => {
    setInputState(value)
    setHasComposerContent(!!value.trim())
  }, [])
  const handleComposerContentChange = useCallback((has: boolean) => {
    setHasComposerContent(has)
  }, [])
  // Passed to sendMessage so its internal setInput('') also clears the editor —
  // an already-empty → empty value transition can't drive the controlled sync.
  const clearComposerInput = useCallback((value: string) => {
    setInput(value)
    if (value === '') inputRef.current?.setMarkdown('')
  }, [setInput])

  // --- Disguises: the chat's ledger, drawn over the real characters ---
  // Every name and face the Salon prints for a seat goes through this overlay
  // (a line carries the name it was spoken under); the participants keep the
  // real characters.
  const disguises = useDisguiseLedger(id)

  // --- Whisper support ---
  // Seat → the name it goes by now (a disguise's, while one is worn).
  const participantNames = useMemo(() => {
    const names: Record<string, string> = {}
    if (chat?.participants) {
      for (const p of chat.participants) {
        if (p.character?.name) {
          names[p.id] = disguises.shownName(p.id, p.character.name)
        }
      }
    }
    return names
  }, [chat?.participants, disguises])

  // Character id → name, for the Staff bar of a message a character announces
  // (`customAnnouncer`) — participants first, then the off-scene cards.
  const announcerNames = useMemo(() => {
    const names: Record<string, string> = {}
    for (const c of chat?.offSceneCharacters ?? []) {
      if (c.name) names[c.id] = c.name
    }
    for (const p of chat?.participants ?? []) {
      if (p.character?.id && p.character.name) names[p.character.id] = p.character.name
    }
    return names
  }, [chat?.participants, chat?.offSceneCharacters])

  // A `/` command's immediate built-in run acts as Run Tool's default would:
  // the first active character seat.
  const slashDefaultCharacterId = useMemo(
    () =>
      (chat?.participants ?? []).find(p => p.type === 'CHARACTER' && p.isActive && !p.removedAt)?.character?.id ?? null,
    [chat?.participants]
  )

  // The `@` typeahead lists this chat's cast ahead of everyone else.
  const castCharacterIds = useMemo(
    () =>
      (chat?.participants ?? [])
        .filter(p => p.status !== 'removed' && p.character?.id)
        .map(p => p.character!.id),
    [chat?.participants]
  )

  const handleWhisper = useCallback((participantId: string) => {
    const participant = chat?.participants.find(p => p.id === participantId)
    const name = disguises.shownName(participantId, participant?.character?.name || 'Unknown')
    setWhisperTarget({ participantId, name })
  }, [chat?.participants, disguises])

  const handleDisguise = useCallback((participantId: string) => {
    setDisguiseTargetId(participantId)
  }, [])

  const userParticipantIdSet = useMemo(() => {
    if (!chat?.participants) return new Set<string>()
    return new Set(
      chat.participants
        .filter(p => p.controlledBy === 'user')
        .map(p => p.id)
    )
  }, [chat?.participants])

  // Pascal's custom-tool roster, read only to decide whether the composer's
  // custom-tools button exists at all — an empty roster means no definitions are
  // in scope and the button would open onto nothing. The dropdown refetches this
  // key itself on open; this read just gates the gutter slot.
  const customToolsQuery = useQuery({
    queryKey: queryKeys.customTools.byChat(id),
    queryFn: ({ signal }) =>
      apiFetch<{ tools: unknown[]; errors?: unknown[] }>(`/api/v1/chats/${id}/custom-tools`, { signal }),
  })
  // Show the gutter button when there is anything to say — a runnable tool OR a
  // definition that failed to load. Gating on tools alone hides the error badge
  // exactly when it is most needed: a user whose only .tool.json is malformed
  // would otherwise get no button, no badge, and no hint that the file was even
  // seen. A broken tool is not the same as no tool, and must not look like one.
  const customToolsAvailable =
    (customToolsQuery.data?.tools?.length ?? 0) > 0 ||
    (customToolsQuery.data?.errors?.length ?? 0) > 0

  // The Host's old "spoken of" cards stay in the transcript but not the feed:
  // an absent character's name now carries a chip with the same card on hover
  // (`useChatMentions`, `MentionChip`).
  const visibleMessages = useMemo(() => {
    return messages.filter(msg =>
      !isOffSceneMentionIntroduction(msg) &&
      isMessageVisibleToOperator(msg, {
        showAllWhispers,
        userParticipantIds: userParticipantIdSet,
      }),
    )
  }, [messages, showAllWhispers, userParticipantIdSet])

  // Fold character-initiated tool results into the assistant message that
  // called them, so they render inside the character's bubble rather than as
  // standalone rows in the flow. User/Prospero-initiated runs stay standalone.
  // This grouped list drives virtualization and rendering downstream.
  const renderMessages = useMemo(
    () => groupToolMessagesIntoAssistants(visibleMessages),
    [visibleMessages],
  )

  // Layer render-items on top of renderMessages: runs of consecutive collapsed
  // announcements coalesce into one flex-wrapping chip row, so they pack
  // horizontally instead of each taking a full-width virtualized row. Depends on
  // expandedSystemMessageIds because expanding one announcement breaks it out of
  // its group. This is what the virtualizer indexes over.
  //
  // A closed (docked) Green Room is laid into the same list as a card at the
  // head of its part of the conversation, so it scrolls with the transcript.
  // It is a UI record only; nothing here reaches a model.
  //
  // When the chat is wide enough the Call Board takes the announcements out of
  // the chat column instead (board mode): each one rides on the message it
  // precedes and is drawn in that row's board cell.
  const greenRoom = useGreenRoom()
  const callBoard = useCallBoard({ scrollerRef: messagesContainerRef, messages: renderMessages })
  const boardMode = callBoard.boardMode
  const renderItems = useMemo(
    () => insertGreenRoomItems(
      boardMode ? buildBoardRenderItems(renderMessages) : buildRenderItems(renderMessages, expandedSystemMessageIds),
      greenRoom.docked,
    ),
    [boardMode, renderMessages, expandedSystemMessageIds, greenRoom.docked],
  )
  // The ids on the page when a Green Room begins mark where its card docks.
  const greenRoomMessagesRef = useRef(messages)
  useEffect(() => {
    greenRoomMessagesRef.current = messages
  }, [messages])
  const currentMessageIds = useCallback(() => greenRoomMessagesRef.current.map(m => m.id), [])

  // --- Modal state hook ---
  const modals = useModalState()

  // --- Document Mode hook (Scriptorium Phase 3.5) ---
  // The Librarian announces document opens and saves as ASSISTANT-role system messages, so the
  // user never loses their turn. The hook hands us the server-persisted message; we just append.
  const appendLibrarianMessage = useCallback((message: Message) => {
    setMessages(prev => appendMessageOnce(prev, message))
  }, [setMessages])
  const documentModeHook = useDocumentMode({
    chatId: id,
    chat,
    onLibrarianMessage: appendLibrarianMessage,
  })
  const [showDocumentPicker, setShowDocumentPicker] = useState(false)

  // --- Terminal Mode hook ---
  // Mirrors Document Mode: persists layout state on the chat record so the
  // pane comes back on reload. The Ariel session-opened announcement is posted
  // server-side when we spawn, so the hook also calls fetchChat after spawn.
  const terminalModeHook = useTerminalMode({
    chatId: id,
    chat,
    fetchChat: () => fetchChat(),
  })
  const terminalCtxValue = useMemo(
    () => ({
      terminalMode: terminalModeHook.terminalMode,
      activeTerminalSessionId: terminalModeHook.activeTerminalSessionId,
    }),
    [terminalModeHook.terminalMode, terminalModeHook.activeTerminalSessionId],
  )

  // --- File attachments hook ---
  const fileHook = useFileAttachments(id, chat?.projectId)
  const { attachedFiles, setAttachedFiles, uploadingFile } = fileHook
  const { handleFileSelect, removeAttachedFile, uploadFile } = fileHook
  const { conflictInfo, isConflictDialogOpen, resolvingConflict, handleConflictResolution, cancelConflict } = fileHook

  // --- Impersonation hook ---
  const impersonation = useImpersonation({
    chatId: id,
    chat,
    fetchChat,
    setSelectLLMProfileDialogState: modals.setSelectLLMProfileDialogState,
  })

  // --- Participants hook (with the impersonation overlay) ---
  const participantsWithImpersonation = useParticipants({
    chat,
    messages,
    impersonatingParticipantIds: impersonation.impersonatingParticipantIds,
  })

  // --- Draft persistence hook ---
  const { persistDraft, clearDraft, restoreDraft } = useDraftPersistence({ chatId: id, setInput })

  // --- Memory actions hook ---
  const memoryActions = useMemoryActions({
    chatId: id,
    chatMemoryCount,
    setChatMemoryCount: chatDataHook.setChatMemoryCount,
  })

  // --- Summary actions hook ---
  const summaryActions = useSummaryActions({ chatId: id })

  // --- LLM logs hook ---
  const llmLogs = useLLMLogs({
    chatId: id,
    messages,
  })
  // Extract stable references for use in effects
  const { toggleInspector, inspectorOpen } = llmLogs

  // --- Chat controls hook ---
  const chatControls = useChatControls({
    chatId: id,
    chat,
    participantData: participantsWithImpersonation.participantData,
    participantsAsBase: participantsWithImpersonation.participantsAsBase,
    turnState,
    streamingRef,
    isPaused,
    setIsPaused,
    fetchChat,
    setTurnState,
    setChat,
    startBackgroundPolling,
  })

  // --- Storyteller board: the send's stream fills the board's cached round ---
  const storytellerQueryClient = useQueryClient()
  const handleStorytellerEvent = useCallback((event: StorytellerStreamEvent) => {
    const key = queryKeys.chats.storytellerRound(id)
    if (event.kind === 'round') {
      storytellerQueryClient.setQueryData<StorytellerRoundResponse>(key, { round: event.round })
    } else if (event.kind === 'bid') {
      storytellerQueryClient.setQueryData<StorytellerRoundResponse>(key, (prev) =>
        prev?.round && prev.round.id === event.roundId ? { round: withBid(prev.round, event.bid) } : prev)
    } else {
      void storytellerQueryClient.invalidateQueries({ queryKey: key })
    }
  }, [id, storytellerQueryClient])

  // --- SSE Streaming hook ---
  // The Green Room: a chat cast but not yet opened is opened here, narrated in
  // a panel pinned above the transcript; a watched join narrates the same way.
  const sseStreaming = useSSEStreaming({
    onGreenRoom: greenRoom.onEvent,
    chatId: id,
    setMessages,
    isMultiChar: participantsWithImpersonation.isMultiChar,
    hasActiveCharacters: participantsWithImpersonation.hasActiveCharacters,
    participantsAsBase: participantsWithImpersonation.participantsAsBase,
    isPaused,
    setRespondingParticipantId,
    activeTypingParticipantId: impersonation.activeTypingParticipantId,
    impersonatingParticipantIds: impersonation.impersonatingParticipantIds,
    fetchChat,
    clearProvisionalMessages,
    scrollOnUserMessage: () => scrollOnUserMessage(),
    scrollOnStreamComplete: () => scrollOnStreamComplete(),
    setAttachedFiles,
    inputRef: inputRef as React.RefObject<ComposerEditorHandle>,
    getFirstCharacterParticipant: participantsWithImpersonation.getFirstCharacterParticipant,
    setPauseState: chatControls.setPauseState,
    onStorytellerEvent: handleStorytellerEvent,
    onToolResult: (name, success, result) => {
      // React to LLM opening a document
      if (success && name === 'doc_open_document') {
        documentModeHook.reloadFromServer()
      }
      // React to LLM writing/moving/deleting files or folders — any of these can
      // invalidate the editor's cached content, mtime, or path. The server-side
      // move handlers sync chat_documents.filePath so the reload picks up the
      // new path automatically; folder-level renames likewise rewrite the
      // prefix. reloadFromServer re-reads the active document (if still open)
      // and refreshes state, keeping the next autosave from racing on a stale
      // mtime or missing path.
      if (
        success &&
        (name === 'doc_write_file' ||
          name === 'doc_move_file' ||
          name === 'doc_move_folder' ||
          name === 'doc_delete_file' ||
          name === 'doc_delete_folder')
      ) {
        documentModeHook.reloadFromServer()
      }
      // React to LLM focusing on document location (the result carries the
      // target document's identity so the correct pane scrolls).
      if (name === 'doc_focus' && success && result) {
        documentModeHook.handleDocFocus(result as DocFocusTarget)
      }
    },
  })

  // Open a chat that was cast but not yet opened — once per chat per visit.
  // The server walks the opening on this stream (resuming a broken-off one
  // where it stopped) and the greeting streams beneath the Green Room panel.
  const { openChat } = sseStreaming
  const { begin: beginGreenRoom, end: endGreenRoom } = greenRoom
  const openedChatRef = useRef<string | null>(null)
  useEffect(() => {
    if (loading || !chat || chat.id !== id) return
    if (!chat.openingState || chat.openingState === 'done') return
    if (openedChatRef.current === id) return
    openedChatRef.current = id
    beginGreenRoom('The Green Room', currentMessageIds())
    // The panel folds when the stream says `done`; if the stream ends without
    // one (an error, a dropped connection) it folds when the request settles.
    void openChat().finally(endGreenRoom)
  }, [loading, chat, id, openChat, beginGreenRoom, endGreenRoom, currentMessageIds])

  // Continue Elsewhere opens the one New Chat dialog, in continuation mode,
  // pre-filled from this chat.
  const newChatModal = useNewChatModalOptional()
  useEffect(() => {
    if (!modals.continueChatModalOpen || !chat) return
    modals.closeContinueChat()
    if (!newChatModal) {
      showErrorToast('The New Chat dialog is not available here.')
      return
    }
    // Every present seat the operator plays is carried, ticked; with none, the
    // seats they have taken over. An autonomous room's continuation is a room.
    const isRoom = chat.chatType === 'autonomous'
    const present = chat.participants.filter((p) => p.type === 'CHARACTER' && !p.removedAt && p.character?.id)
    const owned = present.filter((p) => p.controlledBy === 'user')
    const takenOver = present.filter((p) => impersonation.impersonatingParticipantIds.includes(p.id))
    const playedSeats = isRoom ? [] : owned.length > 0 ? owned : takenOver
    const playedIds = new Set(playedSeats.map((p) => p.id))
    const opener = present.find((p) => !playedIds.has(p.id))?.character
    newChatModal.open({
      characterId: opener?.id,
      characterName: opener?.name,
      projectId: chat.projectId ?? undefined,
      continuationFromChatId: id,
      initialSelectedCharacterIds: present
        .filter((p) => !playedIds.has(p.id))
        .map((p) => p.character!.id),
      initialUserCharacterIds: playedSeats.map((p) => p.character!.id),
      autonomous: isRoom,
      initialImageProfileId: chat.imageProfileId ?? null,
      initialAvatarGenerationEnabled: chat.avatarGenerationEnabled ?? false,
      // A spicy conversation that changes venue stays spicy by default — and
      // the new chat's Concierge bubble says so. Overridable on the form.
      initialConciergeState: getConciergeState(chat),
    })
  }, [modals, chat, id, newChatModal, impersonation.impersonatingParticipantIds])

  // Two spellings of "busy": `isResponding` is a reply on the wire (stream
  // open or awaited); `isGenerating` also counts the send still being posted.
  // Each site keeps the one it has always used.
  const isResponding = sseStreaming.streaming || sseStreaming.waitingForResponse
  const isGenerating = isResponding || sseStreaming.sending

  // Keep refs in sync with SSE streaming state
  triggerContinueModeRef.current = sseStreaming.triggerContinueMode
  streamingRef.current = isResponding

  // The seat the human is currently speaking as — resolved exactly the way the
  // server attributes a typed message (`findActiveUserParticipant`, honouring
  // the impersonation overlay). Null when the human plays no character (e.g. an
  // all-LLM room). Feeds both the composer's voice cue and the Skip banner: if
  // the composer will take words as this seat, Skip is offered for it too.
  const speakingSeat = useMemo(() => {
    const resolved = findActiveUserParticipant(
      participantsWithImpersonation.participantsAsBase,
      impersonation.activeTypingParticipantId,
      impersonation.impersonatingParticipantIds,
    )
    const seatId = resolved?.id ?? impersonation.activeTypingParticipantId
    if (!seatId) return null
    return participantsWithImpersonation.participantData.find(pp => pp.id === seatId) ?? null
  }, [
    participantsWithImpersonation.participantsAsBase,
    participantsWithImpersonation.participantData,
    impersonation.activeTypingParticipantId,
    impersonation.impersonatingParticipantIds,
  ])

  // The same seat hydrated with its avatar for the composer-side cue.
  const speakingAsSeat = useMemo(() => {
    const p = speakingSeat
    if (!p?.character) return null
    const disguise = disguises.disguiseAt(p.id)
    if (disguise) {
      const face = disguisedFace(disguise)
      return {
        name: face.name,
        title: face.title,
        character: { defaultImage: face.defaultImage, avatarUrl: face.avatarUrl ?? null },
      }
    }
    return {
      name: p.character.name,
      title: p.character.title ?? null,
      character: {
        defaultImage: p.character.defaultImage ?? null,
        avatarUrl: p.character.avatarUrl ?? null,
      },
    }
  }, [speakingSeat, disguises])

  // In Their Own Words: when the instance setting is not 'off' and the composer
  // will attribute this message to a seat the human is *impersonating*, the
  // draft opens in a review dialog first — under 'ask' it waits for the
  // operator to send it as written or ask for a restatement; under 'always'
  // the character's own model starts restating it at once. Owner-persona seats
  // are deliberately out of scope.
  const impersonationVoiceMode = chatSettings?.impersonationVoiceMode ?? 'off'
  const rehearsalTarget = useMemo(() => {
    const p = speakingSeat
    if (!p?.character) return null
    return {
      participantId: p.id,
      characterName: p.character.name,
      characterTitle: p.character.title ?? null,
      avatarSrc: {
        defaultImage: p.character.defaultImage ?? null,
        avatarUrl: p.character.avatarUrl ?? null,
      },
      profileName: p.connectionProfile?.name ?? null,
      modelName: p.connectionProfile?.modelName ?? null,
      systemPrompts: p.character.systemPrompts ?? [],
      selectedSystemPromptId: p.selectedSystemPromptId ?? null,
    }
  }, [speakingSeat])
  const focusComposer = useCallback(() => {
    // Once the dialog that asked has gone, and given the focus back.
    setTimeout(() => inputRef.current?.offerCaret(), 0)
  }, [])
  const impersonationVoice = useImpersonationVoice({
    chatId: id,
    sendMessage: sseStreaming.sendMessage,
    focusComposer,
  })
  // Armed for the current seat (the mode, or null): drives the composer's
  // informational cue. The text-dependent half of the gate is checked at submit
  // time.
  const impersonationVoiceCue =
    impersonationVoiceMode !== 'off'
    && speakingSeat
    && speakingSeat.type === 'CHARACTER'
    && speakingSeat.controlledBy !== 'user'
    && impersonation.impersonatingParticipantIds.includes(speakingSeat.id)
      ? impersonationVoiceMode
      : null

  // Bug 49: the composer's speaking-as follows the current user-driven turn.
  // When the rotation lands on a seat the human drives — their own character OR
  // one they are impersonating (Bug 44 overlay) — and that seat *changes*,
  // default the speaking-as to it, so on the impersonated character's own turn
  // you are speaking as them without a manual switch. Keyed on the turn seat, not
  // on the speaking-as value, so a deliberate SpeakerSelector choice made on the
  // same turn still sticks (it moves `activeTypingParticipantId` without moving
  // the turn, and the ref guard below leaves it alone until the turn moves on).
  // Per-turn presentation default: it sets only the client speaking-as, which the
  // send path forwards as `speakingAsParticipantId`, so a typed message is
  // attributed in turn without persisting a per-turn churn to the record.
  const lastFollowedTurnSeatRef = useRef<string | null>(null)
  const {
    impersonatingParticipantIds: impersonatingIdsForFollow,
    activeTypingParticipantId: activeTypingForFollow,
    setActiveTypingParticipantId: setActiveTypingForFollow,
  } = impersonation
  useEffect(() => {
    const nextId = turnSelectionResult?.nextSpeakerId
    if (!nextId) {
      lastFollowedTurnSeatRef.current = null
      return
    }
    const next = participantsWithImpersonation.participantsAsBase.find(p => p.id === nextId)
    if (!next || !isUserDrivenSeat(next, impersonatingIdsForFollow)) {
      lastFollowedTurnSeatRef.current = null
      return
    }
    // Only react when the user-driven turn seat itself changes — not when the
    // human re-picks the speaking-as on the same turn.
    if (lastFollowedTurnSeatRef.current === nextId) return
    lastFollowedTurnSeatRef.current = nextId
    if (activeTypingForFollow !== nextId) {
      setActiveTypingForFollow(nextId)
    }
  }, [
    turnSelectionResult,
    participantsWithImpersonation.participantsAsBase,
    impersonatingIdsForFollow,
    activeTypingForFollow,
    setActiveTypingForFollow,
  ])

  // Bug 48: starting an impersonation hands the current turn to the newly
  // impersonated seat. Impersonating is an explicit "I'll take this character
  // now", so — unless an LLM is mid-generation — move the current turn to that
  // seat. The turn banner then reads its turn and, via the Bug 49 follow above,
  // the composer speaks as it, so a typed message lands in turn. This is a client
  // presentation of the rotation (the same shape `turnSelectionResult` already
  // holds, recomputed from history once a message is sent); an LLM mid-stream is
  // left undisturbed so we never interrupt a generation in flight.
  // An ordinary chat where the operator plays nobody: the server refuses a post
  // in their voice, so the composer gives way to a notice that offers a seat.
  const seatless = !!chat && (chat.chatType ?? 'salon') === 'salon'
    && participantsWithImpersonation.controlledCharacters.length === 0
  // The composer unmounts under the notice; its editor flushed what was typed
  // into the saved draft as it went. Seed `input` from that draft now, so the
  // composer comes back with the operator's words when they take a seat again
  // — not with the stale `input`, whose next keystroke would overwrite the
  // saved draft.
  useEffect(() => {
    if (seatless) restoreDraft()
  }, [seatless, restoreDraft])
  // An autonomous room: nobody has a seat and the runner never waits for the
  // operator, so the composer gives way to the room's own controls (#670).
  const isAutonomousRoom = chat?.chatType === 'autonomous'
  const roomRun = useRoomRunControls(id, isAutonomousRoom, chat)

  const handleImpersonateAndTakeTurn = useCallback(async (participantId: string) => {
    await impersonation.handleStartImpersonation(participantId)
    if (!streamingRef.current) {
      setTurnSelectionResult({ nextSpeakerId: participantId, reason: 'queue', cycleComplete: false })
    }
  }, [impersonation])

  // --- Outfit hook ---
  // Collect all character IDs from participants so we can fetch wardrobe for all of them
  // (including user-controlled characters that may not have equipped outfits yet)
  // --- Virtualizer ---
  const getItemKey = useCallback((index: number) => {
    return renderItems[index]?.id ?? index
  }, [renderItems])

  // eslint-disable-next-line react-hooks/incompatible-library -- @tanstack/react-virtual exposes hooks the React Compiler can't analyse; safe to opt out of compiler optimisation here
  const virtualizer = useVirtualizer({
    count: renderItems.length,
    getScrollElement: () => messagesContainerRef.current,
    estimateSize: () => 150,
    overscan: 5,
    getItemKey,
  })

  // --- Auto-scroll hook ---
  const {
    scrollOnUserMessage,
    scrollOnStreamComplete,
    isAutoScrollEnabled,
    isSettled,
    isInitialScrollDone,
    isAtBottom,
    scrollToBottom,
  } = useAutoScroll({
    containerRef: messagesContainerRef,
    endRef: messagesEndRef,
    virtualizer,
    messageCount: renderMessages.length,
    itemCount: renderItems.length,
    isStreaming: sseStreaming.streaming,
    isWaitingForResponse: sseStreaming.waitingForResponse,
    streamingContent: sseStreaming.streamingContent,
    isLoading: loading,
    autoScrollOnComplete: chatSettings?.autoScrollOnResponseComplete ?? false,
  })

  // --- Message actions hook ---
  const messageActions = useMessageActions(
    messages,
    setMessages,
    setEditingMessageId,
    setEditContent,
    setViewSourceMessageIds,
    editingMessageId,
    editContent,
    viewSourceMessageIds,
    setInput,
    setAttachedFiles,
    inputRef as React.RefObject<ComposerEditorHandle>,
    messagesEndRef as React.RefObject<HTMLDivElement>,
    chatSettings,
    swipeStates,
  )
  // Resend is the recovery the inline turn error points at; pressing it spends
  // the error line.
  const { clearTurnError } = sseStreaming
  const { resendMessage } = messageActions
  const listMessageActions = {
    ...messageActions,
    resendMessage: async (message: Message) => {
      clearTurnError()
      await resendMessage(message)
    },
  }

  // --- Regeneration ---
  // A re-roll of an already-spoken line. It runs on its own transport, not the
  // turn stream, so it keeps its own state: the composer is shut for its
  // duration, the line being replaced narrates itself, and the strip above the
  // composer carries the stage.
  const regenerationController = useRegeneration()
  const handleRegenerate = useCallback((messageId: string) => {
    void regenerationController.regenerate(messageId, fetchChat, selectSwipeVariant)
  }, [regenerationController, fetchChat, selectSwipeVariant])

  // --- The Concierge's "Try uncensored" ---
  // One click sends the same request straight to the uncensored desk without
  // touching the chat's state: a text line re-rolls as a swipe on the ordinary
  // regeneration transport, a picture is redrawn beside the original, a
  // refused backdrop is queued again. Never offered on a Locked chat.
  //
  // Every dependency here is stable across ordinary renders (and `chat` is
  // reduced to two booleans), because each transcript row compares these
  // handlers by identity: a fresh object per render would redraw them all.
  const { retryPicture, retryBackground } = useConciergeRetry(id, fetchChat, startBackgroundPolling)
  const regenerate = regenerationController.regenerate
  const chatIsLocked = getConciergeState(chat) === 'locked'
  const conciergeRetry = useMemo<ConciergeRetryHandlers | undefined>(() => {
    if (!hasChat || chatIsLocked) return undefined
    return {
      onRetryTurn: (messageId: string) => {
        void regenerate(messageId, fetchChat, selectSwipeVariant, {
          url: retryUncensoredTurnUrl(id, messageId),
        })
      },
      onRetryPicture: (toolMessageId: string) => {
        void retryPicture(toolMessageId)
      },
      onRetryBackground: (refusalMessageId: string) => {
        void retryBackground(refusalMessageId)
      },
    }
  }, [hasChat, chatIsLocked, id, regenerate, fetchChat, selectSwipeVariant, retryPicture, retryBackground])

  // Stable callback wrapper using ref. `nudge` must be forwarded: it is what
  // withholds the "nothing to add" skip option, and a summons that lets the
  // character pass is the difference between one turn and none in a paused room.
  const stableTriggerContinueMode = useCallback(
    async (participantId: string, nudge?: boolean) => {
      await triggerContinueModeRef.current(participantId, nudge)
    },
    []
  )

  // --- Turn management hook ---
  const turnManagement = useTurnManagement(
    id,
    participantsWithImpersonation.participantsAsBase,
    turnState,
    participantsWithImpersonation.userParticipantId,
    setTurnState,
    setTurnSelectionResult,
    stableTriggerContinueMode,
    impersonation.impersonatingParticipantIds,
  )

  // --- Tab title (the browser's title follows the tab in front) ---
  useTabTitle(chat ? entityTabTitle('salon', chat.title) : null)

  // --- Pending tool results ---
  const handleAddPendingToolResult = useCallback((result: Omit<PendingToolResult, 'id' | 'createdAt'>) => {
    const newResult: PendingToolResult = {
      ...result,
      id: clientUuid(),
      createdAt: new Date().toISOString(),
    }
    setPendingToolResults(prev => [...prev, newResult])
  }, [])

  const handleRemovePendingToolResult = useCallback((resultId: string) => {
    setPendingToolResults(prev => prev.filter(r => r.id !== resultId))
  }, [])

  // --- Calculate turn state when messages change ---
  useEffect(() => {
    if (participantsWithImpersonation.participantsAsBase.length === 0 || messages.length === 0) return

    const newTurnState = calculateTurnStateFromHistory({
      messages: toTurnEvents(messages) as Parameters<typeof calculateTurnStateFromHistory>[0]['messages'],
      participants: participantsWithImpersonation.participantsAsBase,
      userParticipantId: participantsWithImpersonation.userParticipantId,
      spokenThisCycleParticipantIds: chat?.spokenThisCycleParticipantIds,
      cycleOrderParticipantIds: chat?.cycleOrderParticipantIds,
    })

    setTurnState(newTurnState)

    let result = selectNextSpeaker(
      participantsWithImpersonation.participantsAsBase,
      participantsWithImpersonation.charactersMap,
      newTurnState,
      participantsWithImpersonation.userParticipantId
    )

    if (!hasRestoredTurnStateRef.current && chat?.lastTurnParticipantId !== undefined) {
      hasRestoredTurnStateRef.current = true
      const persistedParticipantId = chat.lastTurnParticipantId
      const chatIsAllLLM = isAllLLMChat(participantsWithImpersonation.participantsAsBase)

      if (persistedParticipantId === null) {
        if (result.nextSpeakerId !== null && !chatIsAllLLM) {
          result = { ...result, nextSpeakerId: null, reason: 'user_turn' }
        }
      } else {
        const persistedParticipant = participantsWithImpersonation.participantsAsBase.find(
          p => p.id === persistedParticipantId && p.isActive
        )
        if (persistedParticipant && result.nextSpeakerId !== persistedParticipantId) {
          result = { ...result, nextSpeakerId: persistedParticipantId, reason: 'queue' }
        }
      }
    }

    setTurnSelectionResult(result)
  }, [messages, participantsWithImpersonation.participantsAsBase, participantsWithImpersonation.userParticipantId, participantsWithImpersonation.charactersMap, chat?.lastTurnParticipantId, chat?.spokenThisCycleParticipantIds, chat?.cycleOrderParticipantIds])



  // --- Initialization effects ---
  useEffect(() => {
    fetchChat()
    fetchChatMemoryCount()
  }, [fetchChat, fetchChatMemoryCount])

  // When a TerminalEmbed reports its PTY has exited, re-read the transcript so
  // the new Ariel close announcement appears inline. The transcript read, not
  // the whole chat: nothing but a message arrived.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string }>).detail
      if (!detail?.chatId || detail.chatId !== id) return
      void refreshTranscript()
    }
    window.addEventListener('quilltap:terminal-exited', handler)
    return () => window.removeEventListener('quilltap:terminal-exited', handler)
  }, [id, refreshTranscript])

  // The terminal WebSocket pushes `chat-update` server messages when something
  // (e.g., an Ariel periodic terminal-output summary) gets posted to the chat
  // out-of-band. Re-read the transcript so the new message shows up without a
  // manual reload — and, if the write already published its own `chats` hint,
  // the conditional read answers "unchanged" and costs nothing.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string }>).detail
      if (!detail?.chatId || detail.chatId !== id) return
      void refreshTranscript()
    }
    window.addEventListener('quilltap:chat-update', handler)
    return () => window.removeEventListener('quilltap:chat-update', handler)
  }, [id, refreshTranscript])

  // The chat's roleplay template, read from the one template list (so an edit
  // made elsewhere reaches an open Salon). A template without rendering
  // patterns gets them derived exactly as the template's own GET derives them.
  const chatRoleplayTemplateId = chat?.roleplayTemplateId ?? null
  const selectChatTemplate = useCallback(
    (rows: RoleplayTemplate[]): RoleplayTemplate | null => {
      if (!chatRoleplayTemplateId) return null
      const template = rows.find(t => t.id === chatRoleplayTemplateId)
      if (!template) return null
      return template.renderingPatterns && template.renderingPatterns.length > 0
        ? template
        : { ...template, renderingPatterns: generateTemplateRenderingPatterns(template) }
    },
    [chatRoleplayTemplateId],
  )
  const { data: chatRoleplayTemplate } = useRoleplayTemplatesQuery<RoleplayTemplate, RoleplayTemplate | null>({
    select: selectChatTemplate,
    enabled: chatRoleplayTemplateId !== null,
  })
  const activeTemplate = chatRoleplayTemplateId ? chatRoleplayTemplate ?? null : null
  const roleplayRenderingPatterns: RenderingPattern[] | undefined = activeTemplate?.renderingPatterns
  const roleplayDialogueDetection: DialogueDetection | null | undefined = activeTemplate?.dialogueDetection
  const narrationDelimiters: NarrationDelimiters | null | undefined = activeTemplate?.narrationDelimiters
  const composerProseMode = isProseTemplate(activeTemplate)

  // --- Editor focus effect ---
  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.offerCaret()
      inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 100)
    return () => clearTimeout(timer)
  }, [])

  // When generation completes: focus the composer, refresh the LLM logs, and
  // refetch an open document. Always refetch rather than trying to detect
  // doc_* edits — reading a file is cheap and this avoids race conditions with
  // pendingToolCalls being cleared.
  useEffect(() => {
    if (wasGeneratingRef.current && !isGenerating) {
      setTimeout(() => {
        inputRef.current?.offerCaret({ preventScroll: true })
      }, 100)
      llmLogs.refreshLogs()
      if (documentModeHook.documentActive) documentModeHook.handleLLMEditEnd()
    }
    wasGeneratingRef.current = isGenerating
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshLogs and handleLLMEditEnd are stable (useCallback)
  }, [isGenerating, llmLogs.refreshLogs, documentModeHook.documentActive])

  // Only the Salon the focused pane is showing (or one of its child tabs)
  // answers its shortcuts; hidden Salon tabs stay mounted (#263). The chords
  // are the registry's (`lib/keyboard/shortcuts.ts`); `useShortcut` skips
  // dialogs (#304) and, for Escape, text fields.
  const workspaceForKeys = useWorkspaceOptional()
  const salonTabId = useWorkspaceTabId()
  const ownsKeyboard = salonOwnsKeyboard(workspaceForKeys?.state, salonTabId)

  // LLM Inspector, while logging is on.
  const llmLoggingEnabled = chatSettings?.llmLoggingSettings?.enabled !== false
  useShortcut('salon.toggle-inspector', () => {
    toggleInspector()
  }, { enabled: ownsKeyboard && llmLoggingEnabled })

  // Document Mode (Scriptorium Phase 3.5): normal ↔ split, or the picker
  // when no document is open.
  useShortcut('salon.toggle-document', () => {
    if (documentModeHook.documentMode === 'normal') {
      if (documentModeHook.activeDocument) {
        // Re-open existing document in split mode
        documentModeHook.toggleFocusMode()
      } else {
        // No document open — show picker
        setShowDocumentPicker(true)
      }
    } else {
      documentModeHook.closeDocument()
    }
  }, { enabled: ownsKeyboard })

  // Split ↔ focus for an open document.
  useShortcut('salon.toggle-focus', () => {
    if (documentModeHook.documentMode === 'normal' || !documentModeHook.activeDocument) return false
    documentModeHook.toggleFocusMode()
  }, { enabled: ownsKeyboard })

  // Terminal Mode: Ctrl+` (the older Cmd/Ctrl+Shift+T stays bound for the
  // desktop app; a browser keeps it for reopening a closed tab, #518).
  useShortcut('salon.toggle-terminal', () => {
    if (terminalModeHook.terminalMode === 'normal') {
      void terminalModeHook.requestOpen()
    } else {
      void terminalModeHook.hidePane()
    }
  }, { enabled: ownsKeyboard })

  // Escape leaves a full-width document or terminal for the split view.
  useShortcut('salon.exit-focus', () => {
    if (documentModeHook.documentMode === 'focus') {
      documentModeHook.toggleFocusMode()
      return
    }
    if (terminalModeHook.terminalMode === 'focus') {
      terminalModeHook.toggleFocusMode()
      return
    }
    return false
  }, { enabled: ownsKeyboard })
  const macKeyboard = useMacKeyboard()

  // --- Toolbar setup ---
  const { setLeftContent, setRightContent, setConversationSearch } = usePageToolbar()

  // Extract stable setter from modals to avoid unstable object reference in effect deps
  const { setModalImage } = modals

  // Create a stable key for character list to avoid re-running the effect on every render
  // (useParticipants returns a new array reference each time). It carries
  // every field the header reads, so a rename or a new avatar redraws the
  // chips (#305).
  // The header names the company as the room knows it: a disguised seat by
  // the disguise's name and portrait.
  const rawLlmCharacters = participantsWithImpersonation.llmCharacters
  const llmCharacters = useMemo(() => rawLlmCharacters.map(character => {
    const seat = chat?.participants.find(p => p.character?.id === character.id)
    return withDisguisedFace(character, seat ? disguises.disguiseAt(seat.id) : null)
  }), [rawLlmCharacters, chat?.participants, disguises])
  const llmCharacterKey = llmCharacters
    .map(c => [c.id, c.name, characterAvatarSrc(c) ?? ''].join('|'))
    .join(',')

  useEffect(() => {
    if (chat?.title) {
      const getCharacterAvatarUrl = (character: CharacterData): string | null =>
        hideSalonImages ? null : characterAvatarSrc(character)

      // Moderated is the default and renders no badge — the pill means
      // "something other than the default is set." Everything the pill
      // says comes from the presentation table, so it speaks the same
      // words as the list marks and the sidebar's helper text; who set
      // Unmoderated goes in the tooltip, never the colour.
      const conciergeBadge = (() => {
        const conciergeState = getConciergeState(chat)
        if (conciergeState === 'moderated') return null

        const { label, icon, tone } = CONCIERGE_STATE_PRESENTATION[conciergeState]
        const description = describeConciergeState(
          conciergeState,
          {
            setBy: getConciergeProvenance(chat),
            reason: getConciergeReason(chat),
            refusalCount: chat.conciergeRefusalCount,
          },
          chat.dangerCategories ?? undefined,
        )
        const toneSuffix = conciergeToneSuffix(tone)

        return (
          <Tooltip content={<ConciergeTooltipBody {...description} />} placement="bottom">
            <span
              className={`qt-danger-badge${toneSuffix ? ` qt-danger-badge${toneSuffix}` : ''} flex-shrink-0`}
              role="img"
              aria-label={`Concierge: ${label}`}
            >
              <Icon name={icon} className="w-3 h-3" />
              {label}
            </span>
          </Tooltip>
        )
      })()

      setLeftContent(
        <ChatHeaderBreadcrumb
          chatId={id}
          title={chat.title}
          project={chat.projectId && chat.projectName ? { id: chat.projectId, name: chat.projectName } : null}
          characters={llmCharacters.map(character => ({
            id: character.id,
            name: character.name,
            avatarUrl: getCharacterAvatarUrl(character),
          }))}
          storyBackgroundUrl={visibleStoryBackgroundUrl}
          onOpenStoryBackground={() => setModalImage({
            src: visibleStoryBackgroundUrl!,
            filename: storyBackgroundFilename || 'story_background.png',
            fileId: storyBackgroundFileId || undefined,
          })}
          conciergeBadge={conciergeBadge}
        />
      )
    } else {
      setLeftContent(null)
    }
    return () => setLeftContent(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- llmCharacterKey is a stable string proxy for the llmCharacters array
  }, [chat?.projectId, chat?.projectName, chat?.title, chat?.conciergeState, chat?.conciergeSetBy, chat?.conciergeReason, chat?.conciergeRefusalCount, chat?.dangerCategories, llmCharacterKey, setLeftContent, visibleStoryBackgroundUrl, hideSalonImages, storyBackgroundFileId, storyBackgroundFilename, setModalImage])

  // A narrow viewport (below 640 pixels) draws no participant strip: a
  // Participants button in the toolbar opens the sidebar over the whole pane.
  // Its open state lives here; widening the window drops it.
  const narrowViewport = useNarrowLayout()
  const [participantsOpen, setParticipantsOpen] = useState(false)
  if (!narrowViewport && participantsOpen) setParticipantsOpen(false)
  const showParticipantsButton = narrowViewport && modals.showParticipantSidebar
  const sidebarNarrowViewport = useMemo(
    () => (narrowViewport ? { open: participantsOpen, onOpenChange: setParticipantsOpen } : undefined),
    [narrowViewport, participantsOpen],
  )

  // Set cost summary, inspector button and (narrow) Participants button in toolbar right section
  useEffect(() => {
    const showChatTotals = chatSettings?.tokenDisplaySettings?.showChatTotals
    const showInspectorButton = chatSettings?.llmLoggingSettings?.enabled !== false

    if (showChatTotals || showInspectorButton || showParticipantsButton) {
      setRightContent(
        <div className="flex items-center gap-2">
          {showParticipantsButton && (
            <button
              type="button"
              onClick={() => setParticipantsOpen((open) => !open)}
              className={`p-1.5 rounded transition-colors ${
                participantsOpen
                  ? 'qt-bg-primary/15 qt-text-brand'
                  : 'qt-text-secondary hover:qt-text'
              }`}
              title="Participants"
              aria-label="Participants"
              aria-expanded={participantsOpen}
              {...{ [OVERLAY_TOGGLE_ATTRIBUTE]: '' }}
            >
              <Icon name="users" className="w-4 h-4" />
            </button>
          )}
          {showInspectorButton && (
            <button
              type="button"
              onClick={toggleInspector}
              className={`p-1.5 rounded transition-colors ${
                inspectorOpen
                  ? 'qt-bg-primary/15 qt-text-brand'
                  : 'qt-text-secondary hover:qt-text'
              }`}
              title={`LLM Inspector (${shortcutLabel('salon.toggle-inspector', macKeyboard)})`}
              aria-label="Toggle LLM Inspector"
            >
              <Icon name="code" className="w-4 h-4" />
            </button>
          )}
          {showChatTotals && (
            <ChatCostSummary
              chatId={id}
              show={showChatTotals}
              variant="compact"
            />
          )}
        </div>
      )
    } else {
      setRightContent(null)
    }
    return () => setRightContent(null)
  }, [id, chatSettings?.tokenDisplaySettings?.showChatTotals, chatSettings?.llmLoggingSettings?.enabled, setRightContent, toggleInspector, inspectorOpen, macKeyboard, showParticipantsButton, participantsOpen])

  // The cost summary re-reads whenever the transcript grows or shrinks.
  const transcriptLength = messages.length
  useEffect(() => {
    void storytellerQueryClient.invalidateQueries({ queryKey: queryKeys.chats.cost(id) })
  }, [storytellerQueryClient, id, transcriptLength])

  // --- Avatars: the regenerate-avatar watch and each bubble's face ---
  const { handleRegenerateAvatar, getMessageAvatar } = useSalonAvatars({
    chatId: id,
    chat,
    fetchChat,
    disguises,
  })

  // --- UI helpers ---
  const shouldShowAvatars = useCallback(() => {
    if (!chatSettings) return true
    if (chatSettings.avatarDisplayMode === 'GROUP_ONLY') return participantsWithImpersonation.isGroupChat
    return chatSettings.avatarDisplayMode === 'ALWAYS'
  }, [chatSettings, participantsWithImpersonation.isGroupChat])

  const announcerNameFor = useCallback((participantId: string | null | undefined) => {
    if (!participantId) return undefined
    const own = chat?.participants.find(p => p.id === participantId)?.character?.name
    return own ? disguises.shownName(participantId, own) : undefined
  }, [chat?.participants, disguises])

  // A streaming bubble's author, wearing the face the room sees now: a
  // disguised seat streams under the disguise's name and portrait, or the
  // mask when the disguise has no portrait yet.
  const shownCharacterFor = useCallback((participantId: string | null | undefined): CharacterData | undefined => {
    if (!participantId) return undefined
    const character = chat?.participants.find(p => p.id === participantId)?.character
    if (!character) return undefined
    return withDisguisedFace(character, disguises.disguiseAt(participantId))
  }, [chat?.participants, disguises])
  const respondingCharacter = useMemo(
    () => shownCharacterFor(respondingParticipantId),
    [shownCharacterFor, respondingParticipantId],
  )
  const getRespondingCharacter = useCallback(() => {
    if (respondingCharacter) return respondingCharacter
    return participantsWithImpersonation.getFirstCharacter() ?? undefined
  }, [respondingCharacter, participantsWithImpersonation])

  // --- In-conversation search and reveal (header search bar, `?msg=` links) ---
  useMessageReveal({
    chatId: id,
    revealMessageId,
    loading,
    isInitialScrollDone,
    messages,
    renderMessages,
    renderItems,
    getMessageAvatar,
    announcerNames,
    messagesContainerRef,
    virtualizer,
    setExpandedSystemMessageIds,
    setConversationSearch,
    onRevealNotice: callBoard.revealNotice,
  })

  // --- Scene closing ---
  // Help and console chats keep no history; Salon chats and autonomous rooms do.
  const closesOffered = !!chat && (chat.chatType === 'salon' || chat.chatType === 'autonomous' || !chat.chatType)
  const sceneCloses = useSceneCloses(closesOffered ? id : null)
  const sceneCloseCharacterNames = useMemo(() => new Map(
    participantsWithImpersonation.participantData
      .filter(p => p.character?.id && p.character?.name)
      .map(p => [p.character!.id, p.character!.name]),
  ), [participantsWithImpersonation.participantData])
  const handleCloseSceneThrough = useCallback((messageId: string) => modals.openSceneClose(messageId), [modals])
  const handleDismissBefore = useCallback(async (messageId: string) => {
    const ok = await showConfirmation({
      body: 'Dismiss everything before this message? Nothing in it will be filed to any history or closed scene, and the daily sweeps will pass over it.',
      confirmLabel: 'Dismiss earlier messages',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await sceneCloses.dismissBefore.mutateAsync(messageId)
      showSuccessToast('Everything before that message is dismissed.')
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'The messages could not be dismissed'))
    }
  }, [sceneCloses.dismissBefore])
  const handleRemoveClose = useCallback(async (close: SceneCloseView) => {
    await sceneCloses.remove.mutateAsync(close.id)
  }, [sceneCloses.remove])
  const handleCloseSceneFromDrawer = useCallback(() => {
    const last = [...messages].reverse().find(m => m.role !== 'TOOL')
    if (!last) {
      showErrorToast('There is nothing in this chat to close yet.')
      return
    }
    modals.openSceneClose(last.id)
  }, [messages, modals])

  // --- Reattribute handler ---
  const handleReattribute = useCallback((messageId: string) => {
    const message = messages.find(m => m.id === messageId)
    if (message) {
      modals.setReattributeDialogState({
        isOpen: true,
        messageId,
        currentParticipantId: message.participantId || null,
      })
    }
  }, [messages, modals])

  // Terminal Mode entry: hook decides whether to re-attach a still-live bound
  // session, show the session picker, or spawn-and-enter a fresh one.
  const handleOpenTerminal = useCallback(() => {
    void terminalModeHook.requestOpen()
  }, [terminalModeHook])

  const handleReattributed = useCallback(async () => {
    const messageId = modals.reattributeDialogState?.messageId
    modals.setReattributeDialogState(null)
    await fetchChat()
    if (messageId) {
      setTimeout(() => {
        const messageElement = document.getElementById(`message-${messageId}`)
        if (messageElement) {
          messageElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      }, 100)
    }
  }, [fetchChat, modals])

  // Surface the all-LLM pause so it is no longer silent. The pause fires
  // server-side (isPaused set at the turn-count threshold) and the chain-complete
  // SSE event triggers fetchChat, so chat.isPaused flips to true both on a live
  // pause and when loading an already-paused all-LLM room. Keying the opener off
  // that projected field covers both cases without touching the SSE transport.
  // Only fires when the value transitions, so closing the modal (Continue/Stop/
  // Take Over) will not immediately reopen it.
  const { setAllLLMPauseModalOpen } = modals
  useEffect(() => {
    if (chat?.isPaused && participantsWithImpersonation.isAllLLM) {
      setAllLLMPauseModalOpen(true)
    }
  }, [chat?.isPaused, participantsWithImpersonation.isAllLLM, setAllLLMPauseModalOpen])

  // --- All-LLM pause handlers ---
  // "Continue" is the one place in a paused room where the human asks for the
  // conversation back, so it must actually lift the pause before handing the
  // floor on — closing the modal alone left the room paused and every later
  // turn stopping dead after one reply. Resume first and await the persist: the
  // server reads `isPaused` when the continue-mode turn arrives, and would
  // otherwise grant a single turn and stop again.
  const handleAllLLMContinue = useCallback(() => continueAllLLMRoom({
    closeModal: () => modals.setAllLLMPauseModalOpen(false),
    setPauseState: chatControls.setPauseState,
    handleContinue: turnManagement.handleContinue,
  }), [modals, chatControls, turnManagement])

  const handleAllLLMStop = useCallback(() => {
    modals.setAllLLMPauseModalOpen(false)
    chatControls.setPauseState(true)
  }, [modals, chatControls])

  const handleAllLLMTakeOver = useCallback(async (participantId: string) => {
    modals.setAllLLMPauseModalOpen(false)
    await handleImpersonateAndTakeTurn(participantId)
  }, [modals, handleImpersonateAndTakeTurn])

  // The participant cards' actions, read from context by the sidebar's
  // participant list rather than threaded through it as props.
  const chatActions = useMemo<ChatActions>(() => ({
    onNudge: turnManagement.handleNudge,
    onQueue: turnManagement.handleQueue,
    onDequeue: turnManagement.handleDequeue,
    onTalkativenessChange: chatControls.handleTalkativenessChange,
    onRemoveCharacter: chatControls.handleRemoveCharacter,
    onImpersonate: handleImpersonateAndTakeTurn,
    onStopImpersonate: impersonation.handleStopImpersonation,
    connectionProfiles: chatControls.connectionProfiles,
    onConnectionProfileChange: chatControls.handleConnectionProfileChange,
    onSystemPromptChange: chatControls.handleSystemPromptChange,
    onSubpromptsChange: chatControls.handleSubpromptsChange,
    onRebuildSystemPrompt: chatControls.handleRebuildSystemPrompt,
    onRegenerateAvatar: handleRegenerateAvatar,
    onDisguise: handleDisguise,
  }), [
    turnManagement.handleNudge,
    turnManagement.handleQueue,
    turnManagement.handleDequeue,
    chatControls.handleTalkativenessChange,
    chatControls.handleRemoveCharacter,
    handleImpersonateAndTakeTurn,
    impersonation.handleStopImpersonation,
    chatControls.connectionProfiles,
    chatControls.handleConnectionProfileChange,
    chatControls.handleSystemPromptChange,
    chatControls.handleSubpromptsChange,
    chatControls.handleRebuildSystemPrompt,
    handleRegenerateAvatar,
    handleDisguise,
  ])

  // --- Early returns ---
  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-lg">Loading chat...</p>
      </div>
    )
  }

  // #173: the full-page error is for a chat that never loaded. One that is
  // already on screen keeps showing; a failed refresh is a toast (above).
  if (!chat) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-lg qt-text-destructive">Error: {error || 'Chat not found'}</p>
      </div>
    )
  }

  // --- Render ---
  // Combine the two modes for SplitLayout. Focus on either side wins; otherwise
  // either-side split wins; otherwise normal.
  const combinedMode: 'normal' | 'split' | 'focus' =
    documentModeHook.documentMode === 'focus' || terminalModeHook.terminalMode === 'focus'
      ? 'focus'
      : documentModeHook.documentMode === 'split' || terminalModeHook.terminalMode === 'split'
        ? 'split'
        : 'normal'

  const isTerminalModeActive = terminalModeHook.terminalMode !== 'normal'

  return (
    <ImagesHiddenProvider hidden={hideSalonImages}>
    <TerminalModeContext.Provider value={terminalCtxValue}>
    <DisguiseOverlayProvider value={disguises}>
    <div
      className="qt-chat-layout"
      style={visibleStoryBackgroundUrl ? { '--story-background-url': `url('${visibleStoryBackgroundUrl}')` } as React.CSSProperties : undefined}
    >
      <div className="qt-chat-main">
        <h1 className="sr-only">{chat?.title || 'The Salon'}</h1>
        <ReplyAnnouncer messages={renderMessages} nameFor={announcerNameFor} />
        <SalonModePanes
          parentChatId={id}
          chatTitle={chat?.title}
          mode={combinedMode}
          dividerPosition={documentModeHook.dividerPosition}
          onDividerPositionChange={documentModeHook.setDividerPosition}
          rightPaneVerticalSplit={terminalModeHook.rightPaneVerticalSplit}
          onRightPaneVerticalSplitChange={terminalModeHook.setRightPaneVerticalSplit}
          focusedDocId={documentModeHook.focusedDocId}
          terminalActive={Boolean(terminalModeHook.activeTerminalSessionId && terminalModeHook.terminalMode !== 'normal')}
          onCloseDocument={documentModeHook.closeDocument}
          onSettleDocuments={documentModeHook.settleDocuments}
          onCloseTerminal={terminalModeHook.hidePane}
          chatContent={
            <>
        {greenRoom.pinned && (
          <GreenRoomPanel state={greenRoom.pinned} onToggle={greenRoom.toggle} onClose={greenRoom.dock} />
        )}
        <SceneCloseProvider
          closes={closesOffered ? sceneCloses.closes : []}
          onCloseThrough={handleCloseSceneThrough}
          onDismissBefore={handleDismissBefore}
          onRemoveClose={handleRemoveClose}
          characterNames={sceneCloseCharacterNames}
        >
        <VirtualizedMessageList
          messages={renderMessages}
          renderItems={renderItems}
          onToggleGreenRoom={greenRoom.toggle}
          virtualizer={virtualizer}
          messagesContainerRef={messagesContainerRef}
          messagesEndRef={messagesEndRef}
          editingMessageId={editingMessageId}
          editContent={editContent}
          viewSourceMessageIds={viewSourceMessageIds}
          expandedSystemMessageIds={expandedSystemMessageIds}
          onToggleSystemMessageExpanded={toggleSystemMessageExpanded}
          swipeStates={swipeStates}
          onSwitchSwipe={stepSwipe}
          chatSettings={chatSettings}
          roleplayRenderingPatterns={roleplayRenderingPatterns}
          roleplayDialogueDetection={roleplayDialogueDetection}
          isMultiChar={participantsWithImpersonation.isMultiChar}
          participantData={participantsWithImpersonation.participantData}
          turnState={turnState}
          streaming={sseStreaming.streaming}
          streamingContent={sseStreaming.streamingContent}
          waitingForResponse={sseStreaming.waitingForResponse}
          concurrentStreams={sseStreaming.concurrentStreams.map((stream) => ({
            ...stream,
            character: shownCharacterFor(stream.participantId),
          }))}
          chatId={id}
          regeneration={regenerationController.regeneration}
          onRegenerate={handleRegenerate}
          messageActions={listMessageActions}
          turnError={sseStreaming.turnError}
          setEditContent={setEditContent}
          onOverrideDangerFlag={chatControls.handleOverrideDangerFlag}
          conciergeRetry={conciergeRetry}
          onReattribute={handleReattribute}
          onImageClick={(filepath, filename, fileId) => {
            modals.setModalImage({ src: filepath, filename, fileId })
          }}
          onSaveImage={(messageId, attachmentId) => {
            setSaveImageTarget({ messageId, attachmentId })
          }}
          fetchChat={fetchChat}
          messagesWithLogs={llmLogs.messagesWithLogs}
          onViewLLMLogs={llmLogs.handleViewLLMLogs}
          streamingToolBatches={sseStreaming.streamingToolBatches}
          getRespondingCharacter={getRespondingCharacter}
          shouldShowAvatars={shouldShowAvatars}
          getFirstCharacter={participantsWithImpersonation.getFirstCharacter}
          getMessageAvatar={getMessageAvatar}
          participantNames={participantNames}
          announcerNames={announcerNames}
          currentUserId={chat?.user?.id ?? null}
          userParticipantIdSet={userParticipantIdSet}
          isDangerousChat={shouldShowDangerStyling(chat)}
          conciergeDisplay={resolveConciergeSettings(chatSettings, chat).display}
          showThinking={resolveChatSetting('showThinking', { chat, instance: chatSettings }).value}
          thinkingCollapsedByDefault={chatSettings?.thinkingDisplay?.defaultCollapsed ?? true}
          streamingReasoning={sseStreaming.streamingReasoning}
          showScrollToBottom={isSettled && !isAtBottom}
          onScrollToBottom={scrollToBottom}
          viewportRef={callBoard.viewportRef}
          board={boardMode ? callBoard : null}
        />
        </SceneCloseProvider>

        {/* Speaker Selector - shown when controlling multiple characters */}
        {participantsWithImpersonation.controlledCharacters.length >= 2 && (
          <div className="qt-chat-speaker-selector px-4 py-2 border-t qt-border-default">
            <SpeakerSelector
              characters={participantsWithImpersonation.controlledCharacters.map(c => {
                // A disguised seat reads "P (W)" here, with the disguise's face.
                const disguise = disguises.disguiseAt(c.participantId)
                if (!disguise) return c
                const face = disguisedFace(disguise)
                return {
                  ...c,
                  name: disguises.operatorLabel(c.participantId, c.name),
                  character: { defaultImage: face.defaultImage, avatarUrl: face.avatarUrl ?? null },
                }
              })}
              activeParticipantId={impersonation.activeTypingParticipantId}
              onSelect={impersonation.handleSetActiveSpeaker}
              disabled={isResponding}
            />
          </div>
        )}

        {/* Skip banner: shown whenever the human can type as a seat — their own
            character OR one they are impersonating this session (Bug 46: the
            overlay, not the bare `controlledBy` column) — and not only when the
            rotation has formally landed on it (bug 123). If the composer will
            take words as this seat, Skip is offered for it too: a pass is "let
            someone else respond", and that is as meaningful mid-rotation as it
            is on-turn. The wording says whose turn it is; only the must-speak
            guard withholds the button.

            Bug 146: the banner is about the FLOOR, not about the composer. With
            two seats the human drives, "whose turn is it" and "whose voice will
            the composer take" disagree routinely — the rotation moves every
            turn, the speaking-as only follows it as a client-side default. When
            they disagree, passing the *composer's* seat records a Host
            turn-pass for a seat that never held the floor and leaves the real
            turn outstanding, so the human is prompted again. `resolveFloorSeatId`
            settles it: the rotation's seat wins when it is one the human drives,
            and the composer's seat is kept only for the off-turn case bug 123
            added. */}
        {(() => {
          if (isGenerating) return null
          if (!participantsWithImpersonation.hasActiveCharacters) return null
          const floorSeatId = resolveFloorSeatId(
            turnSelectionResult?.nextSpeakerId,
            participantsWithImpersonation.participantsAsBase,
            impersonation.impersonatingParticipantIds,
            speakingSeat?.id ?? null,
          )
          const seat = floorSeatId
            ? participantsWithImpersonation.participantData.find(pp => pp.id === floorSeatId) ?? null
            : null
          if (!seat || !isUserDrivenSeat({ id: seat.id, controlledBy: seat.controlledBy ?? 'llm' }, impersonation.impersonatingParticipantIds)) return null
          const name = seat.character?.name ? disguises.shownName(seat.id, seat.character.name) : 'this character'
          const isSeatsTurn = turnSelectionResult?.nextSpeakerId === seat.id
          // The composer is pointed somewhere else — say so rather than inviting
          // words that would land in another character's voice. Normally the Bug
          // 49 turn-follow has already moved it; this is the reload case and the
          // deliberate same-turn SpeakerSelector choice.
          const composerElsewhere = isSeatsTurn && speakingSeat?.id !== seat.id

          // Must-speak guard: when every other active character has passed since
          // the last substantive message, the floor falls to this participant and
          // the Skip button is withheld (the server rejects the POST too). Only
          // `all-others-skipped` blocks — computed via the shared function so the
          // client and server agree. Best-effort: any failure leaves Skip enabled.
          let mustSpeak = false
          try {
            if (seat.character) {
              const eligibility = computeSkipEligibility({
                events: toTurnEvents(messages),
                participants: participantsWithImpersonation.participantsAsBase as unknown as ChatParticipantBase[],
                respondingParticipantId: seat.id,
                respondingCharacter: seat.character as unknown as Character,
                summoned: false,
                turnSkippingEnabled: resolveChatSetting('turnSkipping', { chat }).value,
              })
              mustSpeak = eligibility.mustSpeakReason === 'all-others-skipped'
            }
          } catch {
            mustSpeak = false
          }

          return (
            <div className="qt-chat-user-turn-banner flex items-center justify-between px-4 py-2 border-t qt-border-default text-sm">
              <span className="qt-text-secondary">
                {mustSpeak
                  ? `Everyone else has passed — it falls to ${name} to say something.`
                  : composerElsewhere
                    ? `${name}'s turn — switch the speaker to them to type, or skip to let someone else respond.`
                    : isSeatsTurn
                      ? `${name}'s turn — type as them, or skip to let someone else respond.`
                      : `Speaking as ${name} — type, or skip to let someone else take the floor.`}
              </span>
              {!mustSpeak && (
                <button
                  type="button"
                  onClick={() => turnManagement.handleSkipUserTurn(seat.id)}
                  className="qt-button-secondary px-3 py-1 rounded text-sm"
                >
                  Skip
                </button>
              )}
            </div>
          )
        })()}

        {/* Storyteller: the round's board, above the composer */}
        {chat?.turnMode === 'storyteller' && (
          <StorytellerBoard
            chatId={id}
            busy={isGenerating}
            avatarFor={(participantId) => {
              const disguise = disguises.disguiseAt(participantId)
              if (disguise) return disguisedFace(disguise).avatarUrl ?? null
              const character = chat?.participants.find(p => p.id === participantId)?.character
              return character as unknown as AvatarImageSource | undefined
            }}
            onRun={sseStreaming.runStorytellerSelection}
          />
        )}

        {/* What a Carina answerer, an inline Brahma or a custom tool's
            researcher is doing while this chat waits on it. Empty otherwise. */}
        <AgentRunLog scope={id} variant="strip" />

        {/* Chat Composer — or, in an autonomous room, the room's controls
            (#670); or, where the operator plays nobody in an ordinary chat,
            the notice that offers them a seat (#671). */}
        {isAutonomousRoom ? (
          <AutonomousRoomComposerNotice
            runState={roomRun.runState}
            runStateMessage={roomRun.runStateMessage}
            runBusy={roomRun.busy}
            onRunAction={roomRun.run}
            llmSeats={participantsWithImpersonation.llmParticipants.map((p) => ({ id: p.id, name: p.characterName }))}
            onTakeOver={handleImpersonateAndTakeTurn}
            onInform={modals.openInform}
            onInsertAnnouncement={modals.openInsertAnnouncement}
            onGenerateImage={modals.openStandaloneGenerateImage}
            onEditRoom={modals.openEditEnclave}
            disabled={isGenerating}
          />
        ) : seatless ? (
          <SeatlessComposerNotice
            llmSeats={participantsWithImpersonation.llmParticipants.map((p) => ({ id: p.id, name: p.characterName }))}
            onTakeOver={handleImpersonateAndTakeTurn}
            onAddCharacter={modals.openAddCharacterAsUser}
            disabled={isGenerating}
          />
        ) : (
          <ChatComposer
            id={id}
            speakingAs={speakingAsSeat}
            voiceRehearsal={impersonationVoiceCue}
            mentionPriorityCharacterIds={castCharacterIds}
            input={input}
            setInput={setInput}
            // Bug 67: in raw-source view the textarea is the visible surface and
            // the editor bridge is suspended, so `input` — not the editor's
            // presence flag — is what decides whether there is anything to send.
            hasContent={resolveComposerHasContent(modals.showPreview, input, hasComposerContent)}
            onContentChange={handleComposerContentChange}
            onPersistDraft={persistDraft}
            attachedFiles={attachedFiles}
            onRemoveAttachedFile={removeAttachedFile}
            pendingToolResults={pendingToolResults}
            onRemovePendingToolResult={handleRemovePendingToolResult}
            inputRef={inputRef}
            disabled={sseStreaming.sending || regenerationController.isRegenerating}
            sending={sseStreaming.sending}
            streamInFlight={sseStreaming.isStreamInFlight}
            hasActiveCharacters={participantsWithImpersonation.hasActiveCharacters}
            streaming={sseStreaming.streaming}
            waitingForResponse={sseStreaming.waitingForResponse}
            // A regeneration owns the strip while it runs; nothing else can be
            // generating at the same time, so there is no contest for it.
            responseStatus={regenerationController.regenerationStatus ?? sseStreaming.responseStatus}
            showSource={modals.showPreview}
            setShowSource={modals.setShowPreview}
            uploadingFile={uploadingFile}
            toolExecutionStatus={sseStreaming.toolExecutionStatus}
            onDismissToolExecutionStatus={sseStreaming.dismissToolExecutionStatus}
            customToolsAvailable={customToolsAvailable}
            onCustomToolsClick={() => modals.openCustomTool()}
            onOpenRunTool={modals.openRunTool}
            onOpenCustomTool={modals.openCustomTool}
            onSlashToolRan={fetchChat}
            slashDefaultCharacterId={slashDefaultCharacterId}
            roleplayTemplateId={chat?.roleplayTemplateId}
            proseMode={composerProseMode}
            documentEditingMode={chatControls.documentEditingMode}
            onToggleDocumentEditingMode={chatControls.handleToggleDocumentEditingMode}
            onOpenDocumentClick={() => setShowDocumentPicker(true)}
            isDocumentModeActive={documentModeHook.documentMode !== 'normal'}
            onSubmit={(e, submitOpts) => {
              const establishedFact = !!submitOpts?.establishedFact
              // Read the live text straight from the editor handle — page `input`
              // intentionally lags while typing (that's the decoupling). Except in
              // raw-source view (bug 67), where the textarea is the edited surface
              // and the editor's bridge is suspended: its handle still holds the
              // pre-toggle document, so send what the writer can see.
              const text = resolveComposerSubmitText(
                modals.showPreview,
                input,
                inputRef.current?.getMarkdown(),
              )
              const sendArgs = {
                setInput: clearComposerInput,
                setPendingToolResults,
                clearDraft,
                persistDraft,
              }
              // Deus Ex Machina: a fact needs words, and the server refuses one
              // without them. Nothing is cleared, and the composer stays armed.
              if (establishedFact && !text.trim()) {
                e.preventDefault()
                showInfoToast('A fact must be written down — attachments alone cannot be established.')
                return false
              }
              // In Their Own Words takes the submit over when it is armed; it has
              // already called preventDefault and nothing has been cleared. It
              // never takes an established fact: the exact words are what is true.
              if (
                impersonationVoice.intercept(e, {
                  text,
                  seat: speakingSeat,
                  seatTarget: rehearsalTarget,
                  mode: impersonationVoiceMode,
                  impersonatingParticipantIds: impersonation.impersonatingParticipantIds,
                  attachedFiles,
                  pendingToolResults,
                  sendArgs,
                  establishedFact,
                })
              ) {
                return
              }
              void sseStreaming.sendMessage(
                e,
                text,
                sendArgs.setInput,
                attachedFiles,
                pendingToolResults,
                sendArgs.setPendingToolResults,
                sendArgs.clearDraft,
                sendArgs.persistDraft,
                establishedFact ? { establishedFact: true } : undefined,
              )
            }}
            onFileSelect={handleFileSelect}
            onImagePaste={async (file: File) => {
              try {
                const success = await uploadFile(file)
                if (success) {
                  showSuccessToast('Image pasted and attached')
                }
              } catch (err) {
                showErrorToast(getErrorMessage(err, 'Failed to upload pasted image'))
              }
            }}
            onLibraryFileClick={modals.openLibraryFilePicker}
            onStandaloneGenerateImageClick={modals.openStandaloneGenerateImage}
            onInsertAnnouncementClick={modals.openInsertAnnouncement}
            onComposeMailClick={modals.openComposeMail}
            onInformClick={modals.openInform}
            informParticipantNames={participantNames}
            onStopStreaming={sseStreaming.stopStreaming}
            onToggleRaisedHand={sseStreaming.toggleRaisedHand}
            handRaised={sseStreaming.handRaised}
            handStatus={sseStreaming.handStatus}
            onDismissHandStatus={sseStreaming.dismissHandStatus}
            canRaiseHand={!participantsWithImpersonation.isSingleCharacterChat && !isAutonomousRoom}
            stopping={sseStreaming.stopping}
            onPendingToolResult={handleAddPendingToolResult}
            narrationDelimiters={narrationDelimiters}
            onOpenTerminalClick={handleOpenTerminal}
            isTerminalModeActive={isTerminalModeActive}
          />
        )}
            </>
          }
          documentPanes={documentModeHook.openDocs.map((entry) => ({
            docId: entry.document.id,
            displayTitle: entry.document.displayTitle,
            content: (
              <DocumentPaneBinding
                key={entry.document.id}
                entry={entry}
                mode={documentModeHook.documentMode}
                roleplayTemplateId={chat?.roleplayTemplateId}
                doc={documentModeHook}
              />
            ),
          }))}
          terminalContent={
            terminalModeHook.activeTerminalSessionId && terminalModeHook.terminalMode !== 'normal' ? (
              <TerminalPane
                sessionId={terminalModeHook.activeTerminalSessionId}
                mode={terminalModeHook.terminalMode}
                onToggleFocusMode={terminalModeHook.toggleFocusMode}
                onHidePane={terminalModeHook.hidePane}
                onKill={terminalModeHook.killTerminal}
              />
            ) : null
          }
        />

        {/* Terminal Session Picker Modal */}
        <TerminalSessionPicker
          isOpen={terminalModeHook.showTerminalPicker}
          sessions={terminalModeHook.pickerSessions}
          onAttach={(sessionId) => {
            void terminalModeHook.attachExistingSession(sessionId)
          }}
          onSpawnNew={() => {
            void terminalModeHook.spawnNewSession()
          }}
          onClose={terminalModeHook.closeTerminalPicker}
        />

        {/* Document Picker Modal */}
        <DocumentPickerModal
          isOpen={showDocumentPicker}
          onClose={() => setShowDocumentPicker(false)}
          chatId={id}
          projectId={chat?.projectId}
          projectName={chat?.projectName}
          onSelectDocument={(params) => {
            // The server posts a Librarian announcement, which the hook
            // surfaces via onLibrarianMessage, so the user never loses their turn.
            void documentModeHook.openDocument(params)
            setShowDocumentPicker(false)
          }}
        />

        {/* Merge In… — fold another conversation's characters and summary into
            this one at the latest point. The inverse of Continue Elsewhere.
            Mounted only while open so its state starts fresh each time. */}
        {chat && modals.mergeConversationModalOpen && (
          <MergeConversationModal
            isOpen={modals.mergeConversationModalOpen}
            onClose={modals.closeMergeConversation}
            targetChatId={id}
            existingCharacterIds={chat.participants
              .filter((p) => p.type === 'CHARACTER' && p.character?.id)
              .map((p) => p.character!.id)}
            onMerged={fetchChat}
          />
        )}

        {/* Modals */}
        <ChatModals
          chatId={id}
          chat={chat}
          messages={messages}
          setChat={setChat}
          fetchChat={fetchChat}
          invalidateChatGallery={invalidateChatGallery}
          setAttachedFiles={setAttachedFiles}
          modals={modals}
          impersonationVoice={impersonationVoice}
          isConflictDialogOpen={isConflictDialogOpen}
          cancelConflict={cancelConflict}
          conflictInfo={conflictInfo}
          handleConflictResolution={handleConflictResolution}
          resolvingConflict={resolvingConflict}
          getFirstCharacter={participantsWithImpersonation.getFirstCharacter}
          getFirstUserCharacter={participantsWithImpersonation.getFirstUserCharacter}
          onCharacterAdded={chatControls.handleCharacterAdded}
          onArrivalStream={(response, characterName) => {
            greenRoom.begin(`${characterName} arrives`, currentMessageIds())
            void sseStreaming.readGreenRoomStream(response)
          }}
          onReattributed={handleReattributed}
          onConfirmStopImpersonation={impersonation.handleConfirmStopImpersonation}
          memoryCascadeConfirmation={messageActions.memoryCascadeConfirmation}
          cancelMemoryCascadeConfirmation={messageActions.cancelMemoryCascadeConfirmation}
          handleMemoryCascadeConfirm={messageActions.handleMemoryCascadeConfirm}
          allLLMPauseTurnCount={impersonation.allLLMPauseTurnCount}
          llmParticipants={participantsWithImpersonation.llmParticipants}
          handleAllLLMContinue={handleAllLLMContinue}
          handleAllLLMStop={handleAllLLMStop}
          handleAllLLMTakeOver={handleAllLLMTakeOver}
        />

        {saveImageTarget && (() => {
          const targetMessage = messages.find((m) => m.id === saveImageTarget.messageId)
          const attachments = targetMessage?.attachments ?? []
          return (
            <SaveImageDialog
              isOpen={!!saveImageTarget}
              onClose={() => setSaveImageTarget(null)}
              target={{
                kind: 'message',
                chatId: id,
                messageId: saveImageTarget.messageId,
                fileId: saveImageTarget.attachmentId,
              }}
              attachments={attachments}
              onSaved={(info) => {
                showSuccessToast(`Saved to ${info.mountPoint}`)
                invalidateChatGallery()
              }}
            />
          )
        })()}
      </div>

      <LLMInspectorPanel
        isOpen={llmLogs.inspectorOpen}
        onClose={llmLogs.closeInspector}
        logs={llmLogs.allChatLogs}
        loading={llmLogs.loading}
        scrollToMessageId={llmLogs.inspectorScrollToMessageId}
        onRefresh={llmLogs.refreshLogs}
        loggingEnabled={chatSettings?.llmLoggingSettings?.enabled !== false}
      />

      {modals.showParticipantSidebar && (
        <ChatActionsProvider value={chatActions}>
        <ChatSidebar
          participants={participantsWithImpersonation.participantData}
          turnState={turnState}
          turnSelectionResult={turnSelectionResult}
          isGenerating={isResponding}
          userParticipantId={participantsWithImpersonation.userParticipantId}
          respondingParticipantId={respondingParticipantId}
          isPaused={isPaused}
          onTogglePause={chatControls.togglePause}
          turnMode={chat?.turnMode ?? 'rotation'}
          onSetTurnPosition={chatControls.setTurnPosition}
          onNextRound={turnManagement.handleContinue}
          storytellerInviteFilter={chat?.storytellerInviteFilter === true}
          onToggleStorytellerInviteFilter={chatControls.toggleStorytellerInviteFilter}
          onSkip={turnManagement.handleContinue}
          onAddCharacter={modals.openAddCharacter}
          impersonatingParticipantIds={impersonation.impersonatingParticipantIds}
          activeTypingParticipantId={impersonation.activeTypingParticipantId}
          onParticipantSettingsChange={chatControls.handleParticipantSettingsChange}
          onWhisper={handleWhisper}
          chatId={id}
          // Chat section
          agentModeEnabled={chatControls.agentModeEnabled}
          agentModeChatValue={chat?.agentModeEnabled ?? null}
          onAgentModeToggle={chatControls.handleToggleAgentMode}
          inheritedSettings={chat?.inheritedSettings}
          roleplayTemplateId={chat?.roleplayTemplateId}
          onChatUpdated={fetchChat}
          projectName={chat?.projectName}
          projectId={chat?.projectId}
          scenarioText={chat?.scenarioText}
          onProjectClick={modals.openChatProject}
          imageProfileId={chat?.imageProfileId}
          alertCharactersOfLanternImages={chat?.alertCharactersOfLanternImages}
          avatarGenerationEnabled={chat?.avatarGenerationEnabled}
          timelineMode={chat?.timelineMode}
          conciergeState={getConciergeState(chat)}
          conciergeProvenance={{
            setBy: getConciergeProvenance(chat),
            reason: getConciergeReason(chat),
            refusalCount: chat?.conciergeRefusalCount,
          }}
          onToolSettingsClick={modals.openToolSettings}
          onRunToolClick={() => modals.openRunTool()}
          onCloseSceneClick={closesOffered ? handleCloseSceneFromDrawer : undefined}
          storyBackgroundsEnabled={chatSettings?.storyBackgroundsSettings?.enabled ?? false}
          onRegenerateBackgroundClick={chatControls.handleRegenerateBackground}
          // Visibility section
          isMultiChar={participantsWithImpersonation.isMultiChar}
          showAllWhispers={showAllWhispers}
          onToggleAllWhispers={() => setShowAllWhispers(!showAllWhispers)}
          allowCrossCharacterVaultReads={chatControls.allowCrossCharacterVaultReads}
          onToggleCrossCharacterVaultReads={chatControls.handleToggleCrossCharacterVaultReads}
          coreWhisperEnabled={chatControls.coreWhisperEnabled}
          onSetCoreWhisperEnabled={chatControls.handleSetCoreWhisperEnabled}
          coreWhisperInterval={chatControls.coreWhisperInterval}
          onSetCoreWhisperInterval={chatControls.handleSetCoreWhisperInterval}
          turnSkippingEnabled={chatControls.turnSkippingEnabled}
          onSetTurnSkippingEnabled={
            qualifiesForTurnSkipping(
              participantsWithImpersonation.participantsAsBase as unknown as ChatParticipantBase[],
            )
              ? chatControls.handleSetTurnSkippingEnabled
              : undefined
          }
          showThinking={chatControls.showThinking}
          onSetShowThinking={chatControls.handleSetShowThinking}
          answerConfirmationOverride={chatControls.answerConfirmationOverride}
          onSetAnswerConfirmationOverride={chatControls.handleSetAnswerConfirmationOverride}
          webSearchProviderName={chatControls.webSearchProviderName}
          onSetWebSearchProviderName={chatControls.handleSetWebSearchProviderName}
          // Organize section
          onRenameClick={modals.openRename}
          onStateClick={modals.openStateEditor}
          onContinueChatClick={modals.openContinueChat}
          onMergeConversationClick={modals.openMergeConversation}
          onRebuildSummaryClick={summaryActions.handleRebuildSummary}
          galleryCount={chatGalleryTotal}
          onGalleryClick={modals.openGallery}
          isAutonomousRoom={isAutonomousRoom}
          onEditEnclaveClick={modals.openEditEnclave}
          // Edit Content section
          onSearchReplaceClick={modals.openSearchReplace}
          onBulkCharacterReplaceClick={modals.openBulkReplace}
          onReextractMemoriesClick={memoryActions.handleReextractMemories}
          onDeleteChatMemoriesClick={memoryActions.handleDeleteChatMemories}
          chatMemoryCount={chatMemoryCount}
          narrowViewport={sidebarNarrowViewport}
        />
        </ChatActionsProvider>
      )}

      <EditEnclaveModal
        isOpen={modals.editEnclaveModalOpen}
        onClose={modals.closeEditEnclave}
        chatId={id}
        currentTitle={chat?.title ?? ''}
        onSaved={async () => {
          modals.closeEditEnclave()
          await fetchChat()
        }}
      />

      {whisperTarget && (
        <WhisperDialog
          isOpen={!!whisperTarget}
          targetName={whisperTarget.name}
          targetParticipantId={whisperTarget.participantId}
          chatId={id}
          speakingAsParticipantId={impersonation.activeTypingParticipantId}
          onClose={() => setWhisperTarget(null)}
          onSent={async () => {
            // The dialog already closed itself through onClose. Clearing the
            // target here would close a second whisper opened while this
            // one's reply streamed (#288).
            await fetchChat()
          }}
        />
      )}

      {disguiseTargetId && (() => {
        const seated = (chat?.participants ?? []).filter(p => p.type === 'CHARACTER' && !p.removedAt && p.status !== 'removed' && p.character)
        const target = seated.find(p => p.id === disguiseTargetId)
        if (!target?.character) return null
        const runBlocked = chat?.chatType === 'autonomous' && chat?.runState === 'running'
        return (
          <DisguiseDialog
            onClose={() => setDisguiseTargetId(null)}
            chatId={id}
            projectId={chat?.projectId ?? null}
            seat={{ participantId: target.id, characterId: target.character.id, name: target.character.name }}
            otherSeats={seated
              .filter(p => p.id !== target.id)
              .map(p => ({ participantId: p.id, characterId: p.character!.id, name: p.character!.name }))}
            blockedReason={runBlocked ? DISGUISE_RUN_IN_PROGRESS_MESSAGE : null}
          />
        )
      })()}

    </div>
    </DisguiseOverlayProvider>
    </TerminalModeContext.Provider>
    </ImagesHiddenProvider>
  )
}
