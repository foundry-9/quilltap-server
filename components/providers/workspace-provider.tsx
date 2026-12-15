'use client'

/**
 * Workspace Provider
 *
 * Client store for the tabbed workspace: the open-tab set, their pane
 * assignment, the active tab per pane, the focused pane, and the split ratio.
 * Wraps the pure {@link workspaceReducer} with localStorage persistence
 * (debounced) and uuid minting. The actual two-pane rendering lives in the
 * workspace route; this provider only owns state + actions.
 *
 * Keep-alive constraint: this store never decides whether a view is mounted —
 * the host renders every open tab and hides inactive ones via CSS. See
 * `docs/developer/features/complete/tabbed-workspace.md`.
 *
 * @module components/providers/workspace-provider
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  workspaceReducer,
  createInitialState,
  tabIdentity,
  type WorkspaceAction,
} from '@/lib/workspace/workspace-reducer'
import type { PaneId, TabKind, WorkspaceState, WorkspaceTab } from '@/lib/workspace/types'
import {
  hydrateWorkspaceState,
  serializeWorkspaceState,
  workspaceStorageKey,
  type PruneOptions,
} from '@/lib/workspace/workspace-persistence'

/** Stable id for the default home tab (home is a singleton). */
const HOME_TAB_ID = 'home'

/** How long to wait after the last change before persisting. */
const PERSIST_DEBOUNCE_MS = 250

function freshId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // Extremely defensive fallback for environments without Web Crypto.
  return `tab-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
}

/**
 * A tab's veto over a user-initiated close. Resolves `true` when the tab may
 * close, `false` to keep it open (the guard tells the user why). A guard may
 * do work first — a document tab saves its unsaved text before answering.
 */
export type TabCloseGuard = () => Promise<boolean>

export interface OpenTabOptions {
  pane?: PaneId
  focus?: boolean
  title?: string
  icon?: string
  parentTabId?: string
}

export interface WorkspaceContextValue {
  state: WorkspaceState
  /** True once the layout has been hydrated from localStorage (or confirmed empty). */
  hydrated: boolean
  tabs: Record<string, WorkspaceTab>
  /**
   * Open (or focus an existing) tab. De-dupes by kind+chat identity. Returns
   * the resulting tab id (the existing one when de-duped).
   */
  openTab: (kind: TabKind, payload?: unknown, opts?: OpenTabOptions) => string
  /**
   * Close a tab unconditionally (and its child tabs). Programmatic closes —
   * a view dismissing itself after it has settled, the Salon retiring its
   * mode panes — use this. User-initiated closes use {@link requestCloseTab}.
   */
  closeTab: (id: string) => void
  /**
   * The user's close (tab strip ×, Delete on a tab, Ctrl/Cmd+Alt+W): consults
   * the close guards of the tab and of every child tab the close would cascade
   * to, and closes only if all of them agree. Resolves whether it closed.
   */
  requestCloseTab: (id: string) => Promise<boolean>
  /**
   * Register a {@link TabCloseGuard} for a tab. Returns the unregister function.
   * One guard per tab; a later registration replaces an earlier one.
   */
  registerCloseGuard: (tabId: string, guard: TabCloseGuard) => () => void
  moveTab: (id: string, toPane: PaneId, toIndex?: number) => void
  reorderTab: (id: string, toIndex: number) => void
  setActive: (pane: PaneId, id: string) => void
  setFocusedPane: (pane: PaneId) => void
  /** Move a tab into the other pane, creating the split if needed. */
  splitTo: (id: string, pane: PaneId) => void
  unsplit: () => void
  setSplitRatio: (ratio: number) => void
  /**
   * Rename a tab to what its view shows (a chat's title, a character's name).
   * A no-op when the tab is gone or already has that title. Views call it
   * through `useTabTitle`; the Salon names its child tabs with it.
   */
  setTabTitle: (tabId: string, title: string) => void
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

/**
 * The stable `setTabTitle` alone, so a view that only names its tab
 * (`useTabTitle`) does not re-render on every workspace change.
 */
const TabTitleSetterContext = createContext<WorkspaceContextValue['setTabTitle'] | null>(null)

export interface WorkspaceProviderProps {
  children: ReactNode
  /** Scopes the localStorage key (per Quilltap instance, #663). */
  instanceId?: string | null
  /**
   * The instance's id is not known yet (the session is still loading): the
   * saved layout is not read until it is, so a layout saved by another
   * instance on this origin never loads here (#663).
   */
  scopePending?: boolean
  /** Validates persisted chat references on hydrate (dead-tab pruning). */
  isChatValid?: PruneOptions['isChatValid']
}

/**
 * The saved layout for this instance. A layout saved before layouts were
 * scoped (#663) sits under the unscoped key: the first instance to load after
 * the upgrade takes it over (moved to its own key, the unscoped copy removed),
 * so a second instance on the origin does not inherit it. Tabs it holds for
 * chats this instance lacks are dropped after hydration.
 */
export function readScopedLayout(storage: Storage, storageKey: string, instanceId: string | null): string | null {
  const own = storage.getItem(storageKey)
  if (own || !instanceId) return own
  const unscopedKey = workspaceStorageKey(null)
  const legacy = storage.getItem(unscopedKey)
  if (!legacy) return null
  try {
    storage.setItem(storageKey, legacy)
    storage.removeItem(unscopedKey)
  } catch {
    // Storage full or unavailable: use the legacy layout this once.
  }
  return legacy
}

export function WorkspaceProvider({ children, instanceId, scopePending = false, isChatValid }: WorkspaceProviderProps) {
  // Server-safe deterministic default; real layout is hydrated after mount to
  // avoid SSR/localStorage hydration mismatches.
  const [state, dispatch] = useReducer(
    workspaceReducer,
    undefined,
    () => createInitialState(HOME_TAB_ID)
  )

  // A ref to the latest state so action callbacks can read it synchronously
  // (e.g. to resolve an existing tab's id for de-dupe) without re-binding. The
  // reducer is the source of truth for de-dupe, so a one-tick-stale ref only
  // affects the returned id of back-to-back same-kind opens (a non-issue).
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  const storageKey = useMemo(() => workspaceStorageKey(instanceId), [instanceId])
  const hydratedRef = useRef(false)
  // State mirror of `hydratedRef` so consumers (e.g. WorkspaceAddress) re-render
  // and can wait for hydration before acting. Crucial: an `?open=` intent must
  // be applied AFTER localStorage hydration, or the hydrate REPLACE_STATE clobbers
  // the just-opened tab — effects run child-first, so the intent would otherwise
  // win the race and then be overwritten.
  const [hydrated, setHydrated] = useState(false)

  // Keep the chat validator current without re-running hydration. Initialized
  // from the prop so the mount-only hydrate effect reads the right validator.
  const isChatValidRef = useRef(isChatValid)
  useEffect(() => {
    isChatValidRef.current = isChatValid
  }, [isChatValid])

  // Hydrate from localStorage once, after mount and once the instance's id is
  // known (#663: a layout saved by another instance on this origin must not
  // load here).
  useEffect(() => {
    if (hydratedRef.current || scopePending) return
    hydratedRef.current = true
    try {
      const raw = readScopedLayout(window.localStorage, storageKey, instanceId ?? null)
      if (raw) {
        const next = hydrateWorkspaceState(
          raw,
          { isChatValid: isChatValidRef.current },
          freshId()
        )
        dispatch({ type: 'REPLACE_STATE', state: next })
      }
    } catch {
      // Corrupt/unavailable storage — keep the default.
    }
    setHydrated(true)
  }, [storageKey, scopePending, instanceId])

  // Persist (debounced) after every change, but only once hydrated so we never
  // clobber a stored layout with the pre-hydration default.
  useEffect(() => {
    if (!hydratedRef.current) return
    const handle = setTimeout(() => {
      try {
        window.localStorage.setItem(storageKey, serializeWorkspaceState(state))
      } catch {
        // Storage full/unavailable — non-fatal; layout simply won't persist.
      }
    }, PERSIST_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [state, storageKey])

  const dispatchAction = useCallback((action: WorkspaceAction) => dispatch(action), [])

  const openTab = useCallback<WorkspaceContextValue['openTab']>((kind, payload, opts = {}) => {
    const identity = tabIdentity({ kind, payload })
    const existing = Object.values(stateRef.current.tabs).find(
      (t) => tabIdentity(t) === identity
    )
    const id = existing?.id ?? freshId()
    dispatchAction({
      type: 'OPEN_TAB',
      id,
      kind,
      payload,
      title: opts.title,
      icon: opts.icon,
      parentTabId: opts.parentTabId,
      pane: opts.pane,
      focus: opts.focus,
    })
    return id
  }, [dispatchAction])

  const closeTab = useCallback<WorkspaceContextValue['closeTab']>(
    (id) => dispatchAction({ type: 'CLOSE_TAB', id, homeFallbackId: freshId() }),
    [dispatchAction]
  )

  // Close guards live in a ref: registering one must not re-render the
  // workspace, and requestCloseTab reads them at call time.
  const closeGuardsRef = useRef(new Map<string, TabCloseGuard>())
  // A close already being decided, so a double-click on × joins it rather
  // than running a guard (and its save) twice.
  const pendingClosesRef = useRef(new Map<string, Promise<boolean>>())

  const registerCloseGuard = useCallback<WorkspaceContextValue['registerCloseGuard']>(
    (tabId, guard) => {
      closeGuardsRef.current.set(tabId, guard)
      return () => {
        if (closeGuardsRef.current.get(tabId) === guard) closeGuardsRef.current.delete(tabId)
      }
    },
    []
  )

  const requestCloseTab = useCallback<WorkspaceContextValue['requestCloseTab']>(
    (id) => {
      const pending = pendingClosesRef.current.get(id)
      if (pending) return pending

      const run = (async (): Promise<boolean> => {
        const tabs = stateRef.current.tabs
        if (!tabs[id]) return false
        // The close cascades to child tabs, so each of them gets a say too.
        const affected = [
          id,
          ...Object.values(tabs)
            .filter((t) => t.parentTabId === id)
            .map((t) => t.id),
        ]
        for (const tabId of affected) {
          const guard = closeGuardsRef.current.get(tabId)
          if (!guard) continue
          let allowed = false
          try {
            allowed = await guard()
          } catch (error) {
            console.warn('[Workspace] Tab close guard threw; keeping the tab open', { tabId, error })
            allowed = false
          }
          if (!allowed) return false
        }
        closeTab(id)
        return true
      })()

      pendingClosesRef.current.set(id, run)
      void run.finally(() => {
        if (pendingClosesRef.current.get(id) === run) pendingClosesRef.current.delete(id)
      })
      return run
    },
    [closeTab]
  )

  const moveTab = useCallback<WorkspaceContextValue['moveTab']>(
    (id, toPane, toIndex) => dispatchAction({ type: 'MOVE_TAB', id, toPane, toIndex }),
    [dispatchAction]
  )

  const reorderTab = useCallback<WorkspaceContextValue['reorderTab']>(
    (id, toIndex) => {
      const pane = stateRef.current.panes.left.order.includes(id) ? 'left' : 'right'
      dispatchAction({ type: 'MOVE_TAB', id, toPane: pane, toIndex })
    },
    [dispatchAction]
  )

  const setActive = useCallback<WorkspaceContextValue['setActive']>(
    (pane, id) => dispatchAction({ type: 'SET_ACTIVE', pane, id }),
    [dispatchAction]
  )

  const setFocusedPane = useCallback<WorkspaceContextValue['setFocusedPane']>(
    (pane) => dispatchAction({ type: 'SET_FOCUSED_PANE', pane }),
    [dispatchAction]
  )

  const splitTo = useCallback<WorkspaceContextValue['splitTo']>(
    (id, pane) => dispatchAction({ type: 'MOVE_TAB', id, toPane: pane }),
    [dispatchAction]
  )

  const unsplit = useCallback<WorkspaceContextValue['unsplit']>(
    () => dispatchAction({ type: 'UNSPLIT' }),
    [dispatchAction]
  )

  const setSplitRatio = useCallback<WorkspaceContextValue['setSplitRatio']>(
    (ratio) => dispatchAction({ type: 'SET_SPLIT_RATIO', ratio }),
    [dispatchAction]
  )

  const setTabTitle = useCallback<WorkspaceContextValue['setTabTitle']>(
    (tabId, title) => dispatchAction({ type: 'SET_TAB_TITLE', id: tabId, title }),
    [dispatchAction]
  )

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      state,
      hydrated,
      tabs: state.tabs,
      openTab,
      closeTab,
      requestCloseTab,
      registerCloseGuard,
      moveTab,
      reorderTab,
      setActive,
      setFocusedPane,
      splitTo,
      unsplit,
      setSplitRatio,
      setTabTitle,
    }),
    [
      state,
      hydrated,
      openTab,
      closeTab,
      requestCloseTab,
      registerCloseGuard,
      moveTab,
      reorderTab,
      setActive,
      setFocusedPane,
      splitTo,
      unsplit,
      setSplitRatio,
      setTabTitle,
    ]
  )

  return (
    <WorkspaceContext.Provider value={value}>
      <TabTitleSetterContext.Provider value={setTabTitle}>{children}</TabTitleSetterContext.Provider>
    </WorkspaceContext.Provider>
  )
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider')
  }
  return ctx
}

export function useWorkspaceOptional(): WorkspaceContextValue | null {
  return useContext(WorkspaceContext)
}

/** The workspace's `setTabTitle`, or `null` outside a workspace. Stable across renders. */
export function useTabTitleSetter(): WorkspaceContextValue['setTabTitle'] | null {
  return useContext(TabTitleSetterContext)
}
