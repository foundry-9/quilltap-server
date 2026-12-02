'use client'

/**
 * The Disguises dialog — the operator's library of false faces: the outward
 * facts of people who do not exist, kept to be worn by a character in a chat.
 *
 * A container select covers every shelf a disguise can hang on (a
 * character's vault, Quilltap General, a project, a group); below it is the
 * Disguises browser for that shelf. Opened from a Salon chat it browses the
 * chat's project, or General when the chat has none. It is browse-and-edit
 * only: putting a disguise on is the Salon's business, and no character can
 * read a single word of what is kept here.
 *
 * Mounted once at the layout level by `DisguisesDialogProvider`; also pinned
 * to one shelf as a card (`DisguisesPanel`, Prospero's project page).
 *
 * @module components/disguises/disguises-control-dialog
 */

import { useState } from 'react'
import { useDisguisesDialog } from '@/components/providers/disguises-dialog-provider'
import { GENERAL_DISGUISE_CONTAINER, containerOfDisguiseOrigin, type DisguiseContainer } from '@/lib/disguises/container'
import type { DisguisesDialogContext } from '@/components/providers/item-dialog-provider'
import { ItemControlDialogShell, useItemControlState } from '@/components/item-browser/ItemControlDialogShell'
import { ItemImageViewer } from '@/components/item-browser/ItemImageViewer'
import { DisguisesBrowser } from './DisguisesBrowser'
import { DisguiseEditor } from './disguise-editor'
import { DisguiseTransferDialog } from './DisguiseTransferDialog'
import { CopyFromCharacterDialog } from './CopyFromCharacterDialog'
import { useDisguiseListData } from './hooks/useDisguiseListData'
import { useDisguiseActions } from './hooks/useDisguiseActions'

/**
 * The shelf an opener names: a character, a group, a project — and with
 * nothing named (or a chat outside any project), Quilltap General.
 */
export function disguiseContainerForContext(ctx: DisguisesDialogContext | null | undefined): DisguiseContainer {
  if (ctx?.characterId) return { scope: 'character', id: ctx.characterId }
  if (ctx?.groupId) return { scope: 'group', id: ctx.groupId }
  if (ctx?.projectId) return { scope: 'project', id: ctx.projectId }
  return GENERAL_DISGUISE_CONTAINER
}

/** The layout-level dialog: renders the body only while open. */
export function DisguisesControlDialog() {
  const dialog = useDisguisesDialog()
  if (!dialog.isOpen) return null
  const ctx = dialog.context
  return (
    <DisguisesControlDialogInner
      key={`${ctx?.characterId ?? ''}|${ctx?.chatId ?? ''}|${ctx?.projectId ?? ''}|${ctx?.groupId ?? ''}`}
      initialContainer={disguiseContainerForContext(ctx)}
      onClose={dialog.close}
    />
  )
}

/** The Disguises pinned to one shelf, for a card (Prospero's project page). */
export function DisguisesPanel({ container }: { container: DisguiseContainer }) {
  return <DisguisesControlDialogInner asTab fixedContainer initialContainer={container} onClose={() => {}} />
}

interface InnerProps {
  initialContainer: DisguiseContainer
  onClose: () => void
  asTab?: boolean
  /** Hide the container select (a card shows one shelf). */
  fixedContainer?: boolean
}

function DisguisesControlDialogInner({ initialContainer, onClose, asTab = false, fixedContainer = false }: InnerProps) {
  const state = useItemControlState('disguises', initialContainer)
  const { catalogue, container, containerLabel, requestConfirmation, requestAlert } = state
  const [showArchived, setShowArchived] = useState(false)
  const data = useDisguiseListData(container, { includeArchived: showArchived })
  const actions = useDisguiseActions({ container, requestConfirmation, requestAlert })

  const { editor, imageView } = actions
  const overlays = (
    <>
      {/* A row's portrait, full screen — above the dialog and the editor */}
      {imageView?.item.imageFileId && (
        <ItemImageViewer
          kind="disguises"
          onClose={actions.closeImage}
          itemId={imageView.item.id}
          itemTitle={imageView.item.name}
          container={imageView.container}
          fileId={imageView.item.imageFileId}
        />
      )}
      {editor && container && (
        <DisguiseEditor
          container={editor.kind === 'edit' ? containerOfDisguiseOrigin(editor.disguise.origin, container) : container}
          containerLabel={containerLabel}
          disguise={editor.kind === 'edit' ? editor.disguise : null}
          initialFolder={editor.kind === 'create' ? editor.folder : undefined}
          actions={actions}
          onClose={actions.closeEditor}
          onSaved={actions.closeEditor}
        />
      )}
      {actions.copyFromCharacter && container && (
        <CopyFromCharacterDialog
          container={container}
          containerLabel={containerLabel}
          folder={actions.copyFromCharacter.folder}
          characters={catalogue.characters}
          actions={actions}
          onClose={actions.closeCopyFromCharacter}
          onCopied={actions.openCopied}
        />
      )}
      {actions.transfer && container && (
        <DisguiseTransferDialog
          disguise={actions.transfer.item}
          mode={actions.transfer.mode}
          from={actions.addressOf(actions.transfer.item)}
          catalogue={catalogue}
          actions={actions}
          onClose={actions.closeTransfer}
        />
      )}
    </>
  )

  return (
    <ItemControlDialogShell
      kind="disguises"
      state={state}
      asTab={asTab}
      fixedContainer={fixedContainer}
      onClose={onClose}
      overlayOpen={actions.overlayOpen}
      overlays={overlays}
    >
      <DisguisesBrowser
        container={container}
        data={data}
        actions={actions}
        showArchived={showArchived}
        onShowArchivedChange={setShowArchived}
        scrollList={!fixedContainer}
      />
    </ItemControlDialogShell>
  )
}
