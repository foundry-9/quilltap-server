'use client'

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { showConfirmation } from '@/lib/alert'
import { useClickOutside } from '@/hooks/useClickOutside'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { Icon } from '@/components/ui/icon'
import { useDialogPlacement } from '@/components/workspace/pane-dialog-layer'
import {
  dialogOf,
  eventReachesDialog,
  sharesDialogLayer,
  windowLayerProps,
} from '@/components/ui/dialog-routing'

/**
 * Size variants for the modal
 */
export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl' | 'wide' | 'full'

/**
 * Props for the BaseModal component
 */
export interface BaseModalProps {
  /** Whether the modal is currently open */
  isOpen: boolean
  /** Callback when the modal should close */
  onClose: () => void
  /**
   * The modal title displayed in the header. A `headerless` modal still needs
   * one: draw it with `<ModalTitle>` inside the body so the dialog keeps its
   * accessible name.
   */
  title?: ReactNode
  /** A line under the title (`qt-dialog-description`) */
  subtitle?: ReactNode
  /** Extra controls in the header, right-aligned beside the close button */
  headerActions?: ReactNode
  /** The main content of the modal */
  children: ReactNode
  /** Optional footer content (typically FormActions) */
  footer?: ReactNode
  /** Maximum width of the modal - defaults to 'lg' */
  maxWidth?: ModalSize
  /**
   * `alertdialog` for destructive confirmations; `dialog` (the default) for
   * everything else. An open `alertdialog` owns Escape and outside clicks
   * even when it has not taken focus.
   */
  role?: 'dialog' | 'alertdialog'
  /**
   * While true, Escape, an outside click and the header close button do
   * nothing — a backup is being written, a request is in flight.
   */
  busy?: boolean
  /**
   * The dialog holds typed work that closing would throw away — its draft
   * differs from what it opened with. While true, a backdrop click is ignored,
   * and Escape and the header close button ask "Discard changes" / "Keep
   * editing" first. The dialog's own Cancel is not the shell's and still
   * discards; `busy` wins over this. Absent or false: the dialog closes as
   * before. Pass `dirty={false}` to say a modal's inputs hold nothing worth
   * guarding (a picker, a search); `npm run lint` holds every modal with an
   * input to one or the other.
   */
  dirty?: boolean
  /**
   * The modal draws its own header. The shell renders no header strip; put a
   * `<ModalTitle>` somewhere in the children so `aria-labelledby` resolves.
   */
  headerless?: boolean
  /** Additional classes to apply to the modal container */
  className?: string
  /**
   * Classes for the body wrapper, replacing the default
   * `qt-dialog-body-default flex-1 overflow-y-auto` — for dialogs whose body
   * is a split pane or a full-bleed list. The `qt-dialog-body` theme hook is
   * always applied; pass `qt-dialog-body-default` to keep its padding.
   */
  bodyClassName?: string
  /**
   * Classes for the footer, replacing the default `qt-dialog-footer-default`.
   * The `qt-dialog-footer` theme hook is always applied.
   */
  footerClassName?: string
  /**
   * Additional classes for the overlay (the pane's, or the window's) — e.g. a
   * raised `z-[…]` when the modal opens over a viewer already above the
   * dialog layer.
   */
  overlayClassName?: string
  /** Whether to show the close button in the header - defaults to false */
  showCloseButton?: boolean
  /**
   * Whether a click on the backdrop (anywhere outside the dialog) closes it -
   * defaults to true. A form the user is typing into passes `dirty` instead,
   * which ignores the backdrop only while there is something to lose.
   */
  closeOnClickOutside?: boolean
  /** Whether pressing Escape should close the modal - defaults to true */
  closeOnEscape?: boolean
  /** Forwarded to the dialog element, for tests and theme hooks */
  'data-testid'?: string
}

const maxWidthClasses: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '5xl': 'max-w-5xl',
  '6xl': 'max-w-6xl',
  '7xl': 'max-w-7xl',
  wide: 'qt-dialog-wide',
  full: 'max-w-full',
}

/** Marks an open BaseModal's dialog element, so the stack can be read from the DOM. */
const MODAL_ATTR = 'data-qt-modal'

const ModalTitleContext = createContext<string | null>(null)

/**
 * The id the enclosing BaseModal's `aria-labelledby` points at. For a
 * `headerless` modal that labels itself some other way than `<ModalTitle>`.
 */
function useModalTitleId(): string | null {
  return useContext(ModalTitleContext)
}

/**
 * The accessible title of a `headerless` BaseModal, drawn wherever the dialog's
 * own header puts it.
 */
export function ModalTitle({ children, className = 'qt-dialog-title' }: { children: ReactNode; className?: string }) {
  const titleId = useModalTitleId()
  return <h2 id={titleId ?? undefined} className={className}>{children}</h2>
}

/**
 * A BaseModal's place in the tree of open modals: its overlay and the open
 * modals rendered inside its children. The stack is the DOM order of the
 * overlays in their container (a pane's dialog host, or the body), and React
 * appends portals in commit order — child first — so a parent and a nested
 * child mounting in one commit (a workspace tab shown again, or both opened at
 * once) land child-under-parent (#351). After the commit each modal moves any
 * nested child that landed before it, with that child's own nested modals, to
 * the top.
 */
interface ModalNestNode {
  overlay: { current: HTMLDivElement | null }
  children: Set<ModalNestNode>
}

const ModalNestContext = createContext<ModalNestNode | null>(null)

/** Append a modal's overlay to the end of its container, then its nested modals' in turn. */
function moveToTop(node: ModalNestNode): void {
  const overlay = node.overlay.current
  const container = overlay?.parentNode
  if (!overlay || !container) return
  container.appendChild(overlay)
  for (const child of node.children) moveToTop(child)
}

/**
 * Whether another BaseModal was opened over `modal`. Every modal paints at the
 * same z-index, so the one later in the document is the one on top — the stack
 * is the DOM order of the open modals, and nothing else needs to keep it. Each
 * workspace pane has its own stack, under the window's (#645): a modal in the
 * other pane is not above this one; a modal on the window is.
 */
function aModalIsAbove(modal: HTMLElement | null): boolean {
  if (!modal || typeof document === 'undefined') return false
  const open = [...document.querySelectorAll(`[${MODAL_ATTR}]`)].filter((other) => sharesDialogLayer(modal, other))
  const last = open[open.length - 1]
  return last !== undefined && last !== modal && !modal.contains(last)
}

/**
 * Whether an event belongs to another dialog layered over `modal`: a BaseModal
 * opened above it; or its target is inside another dialog, or focus is (a
 * topmost dialog holds focus, so this also covers a click on that dialog's own
 * backdrop); or a confirmation (`alertdialog`, always on top) is open, whether
 * or not it took focus. Only dialogs in `modal`'s own stack count — its pane,
 * or the window above it.
 */
function anotherDialogOwns(modal: HTMLElement | null, target: EventTarget | null): boolean {
  if (typeof document === 'undefined') return false
  if (aModalIsAbove(modal)) return true
  // Another BaseModal is in the stack, and none is above this one, so it is
  // beneath: focus or a click still sitting in it (the opener of a child that
  // has not yet taken focus) does not make it the owner.
  const others = [dialogOf(target), dialogOf(document.activeElement), ...document.querySelectorAll('[role="alertdialog"]')]
  return others.some(
    (dialog) =>
      dialog !== null &&
      dialog !== modal &&
      !modal?.contains(dialog) &&
      !dialog.hasAttribute(MODAL_ATTR) &&
      sharesDialogLayer(modal, dialog),
  )
}

/**
 * The one dialog shell. Every modal in the app is a BaseModal (or a named
 * variant such as `WizardModal`); a lint gate (`scripts/check-modal-shell.mjs`)
 * holds it. The shell owns:
 * - the portal: inside the workspace, into the dialog host of the pane it was
 *   opened from, which covers that pane under its tab strip and sits above
 *   the pane's content (#645); outside it, to `document.body`. Never in place:
 *   `.qt-workspace` is `isolation: isolate`, so an un-portaled overlay paints
 *   under the sticky toolbar (`useDialogPlacement` decides);
 * - focus: in on open, Tab trapped, back to the opener on close;
 * - the stack: only the topmost dialog of its pane (or of the window) answers
 *   Escape or an outside click, so a child dialog (Summon from Lore over Add
 *   Character) is never "outside" its parent; Escape goes to the pane that
 *   holds focus, and a press in the other pane, a tab strip or the rail is
 *   not "outside";
 * - the backdrop, the `busy` guard and the one z-index (`qt-dialog-overlay`);
 * - the `dirty` guard: typed work survives a stray click, and Escape or the
 *   close button asks before discarding it (#516).
 *
 * @example
 * <BaseModal
 *   isOpen={isOpen}
 *   onClose={handleClose}
 *   title="Edit Profile"
 *   footer={
 *     <FormActions
 *       onCancel={handleClose}
 *       onSubmit={handleSubmit}
 *       isLoading={loading}
 *     />
 *   }
 * >
 *   <div className="space-y-4">
 *     <input type="text" ... />
 *   </div>
 * </BaseModal>
 */
export function BaseModal({
  isOpen,
  onClose,
  title,
  subtitle,
  headerActions,
  children,
  footer,
  maxWidth = 'lg',
  role = 'dialog',
  busy = false,
  dirty = false,
  headerless = false,
  className = '',
  bodyClassName = 'qt-dialog-body-default flex-1 overflow-y-auto',
  footerClassName = 'qt-dialog-footer-default',
  overlayClassName = '',
  showCloseButton = false,
  closeOnClickOutside = true,
  closeOnEscape = true,
  'data-testid': testId,
}: BaseModalProps) {
  // Where the dialog portals, and whether it is drawn. A dialog opened in a
  // kept-alive workspace tab stands down while its tab is hidden (Escape
  // included); the caller's state is untouched, so it comes back with the
  // tab. Outside the workspace it is drawn while open.
  const placement = useDialogPlacement(isOpen)
  const shown = placement.shown
  const modalRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const [nest] = useState<ModalNestNode>(() => ({ overlay: overlayRef, children: new Set() }))
  const parentNest = useContext(ModalNestContext)
  const titleId = useId()
  const subtitleId = useId()
  const handleFocusKeyDown = useDialogFocus(modalRef, shown)

  // The discard question is asked once at a time, and its answer closes with
  // the caller's latest onClose.
  const askingRef = useRef(false)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // Escape and the close button: a busy dialog stays, a clean one closes, a
  // dirty one asks first (#516).
  const requestClose = useCallback(() => {
    if (busy) return
    if (!dirty) {
      onClose()
      return
    }
    if (askingRef.current) return
    askingRef.current = true
    void showConfirmation({
      body: DISCARD_BODY,
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      tone: 'danger',
      origin: modalRef.current,
    }).then((discard) => {
      askingRef.current = false
      if (discard) {
        onCloseRef.current()
        return
      }
      // Keep editing: the confirmation hands focus back to what held it; if
      // that was nothing inside this dialog, the dialog itself takes it.
      const modal = modalRef.current
      if (modal && !modal.contains(document.activeElement)) modal.focus()
    })
  }, [busy, dirty, onClose])

  // Only the dialog on top of its pane's stack answers an outside click or
  // Escape, only when the event is that pane's, and a busy one answers
  // neither.
  const closeIfOnTop = useCallback(
    (event?: Event) => {
      if (busy) return
      if (event && !eventReachesDialog(modalRef.current, event)) return
      if (anotherDialogOwns(modalRef.current, event?.target ?? null)) return
      requestClose()
    },
    [busy, requestClose],
  )
  // A dirty dialog ignores the backdrop: a stray click is the accident the
  // guard is for.
  const backdropCloses = closeOnClickOutside && !dirty
  useClickOutside(modalRef, closeIfOnTop, {
    enabled: shown && backdropCloses,
    onEscape: closeOnEscape ? closeIfOnTop : undefined,
  })
  // Escape still needs a listener when outside clicks are off.
  useClickOutside(modalRef, noop, {
    enabled: shown && !backdropCloses && closeOnEscape,
    onEscape: closeIfOnTop,
  })

  // A nested modal paints above its parent, whatever order the portals were
  // appended in (#351). Layout effects run child first, after every portal of
  // the commit is in the DOM: a nested modal registers with its parent, and
  // the parent — whose overlay ref is attached only after its descendants'
  // effects have run — then moves any child that landed before it. A child
  // opened on its own later is appended last and needs nothing.
  useLayoutEffect(() => {
    if (!shown) return
    const node = nest
    parentNest?.children.add(node)
    const mine = node.overlay.current
    if (mine) {
      for (const child of node.children) {
        const theirs = child.overlay.current
        if (theirs && (theirs.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          moveToTop(child)
        }
      }
    }
    return () => { parentNest?.children.delete(node) }
  }, [shown, parentNest, nest])

  if (!shown || !placement.container) return null

  const closeButton = showCloseButton ? (
    <button
      type="button"
      onClick={requestClose}
      disabled={busy}
      className="qt-dialog-close qt-text-secondary hover:qt-text transition-colors disabled:opacity-50"
      aria-label="Close"
    >
      <Icon name="close" className="w-5 h-5" />
    </button>
  ) : null

  // A dialog on the window marks itself, so one opened over it opens on the
  // window too.
  const layerProps = placement.container === document.body ? windowLayerProps : {}

  // p-4 keeps a margin round the dialog on narrow screens. The height reads
  // the container — the pane's host, or the viewport on the body (#645).
  return createPortal(
    <div ref={overlayRef} className={`qt-dialog-overlay p-4 ${overlayClassName}`} {...layerProps}>
      <div
        ref={modalRef}
        className={`qt-dialog ${maxWidthClasses[maxWidth]} qt-dialog-max-height flex flex-col ${className}`}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle && !headerless ? subtitleId : undefined}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={handleFocusKeyDown}
        data-testid={testId}
        {...{ [MODAL_ATTR]: '' }}
      >
        <ModalNestContext.Provider value={nest}>
        <ModalTitleContext.Provider value={titleId}>
          {!headerless && (
            <div className="qt-dialog-header flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 id={titleId} className="qt-dialog-title">{title}</h2>
                {subtitle && <p id={subtitleId} className="qt-dialog-description">{subtitle}</p>}
              </div>
              {(headerActions || closeButton) && (
                <div className="flex items-center gap-2 shrink-0">
                  {headerActions}
                  {closeButton}
                </div>
              )}
            </div>
          )}

          {/* The identity classes are theme hooks and carry no styling; the
              look is the `-default` modifier (or whatever the caller passed). */}
          <div className={`qt-dialog-body ${bodyClassName}`}>{children}</div>

          {footer && <div className={`qt-dialog-footer ${footerClassName}`}>{footer}</div>}
        </ModalTitleContext.Provider>
        </ModalNestContext.Provider>
      </div>
    </div>,
    placement.container
  )
}

function noop() {}

/** The discard question's body: what is lost, and that it stays lost. */
const DISCARD_BODY =
  'There are changes here not yet saved. Close this dialog now and they are lost for good; there is no fetching them back.'

export default BaseModal
