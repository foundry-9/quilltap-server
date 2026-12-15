'use client'

import { useState, useEffect, useMemo, useCallback, useRef, useId } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useTagsQuery } from '@/lib/hooks/use-tags'
import { DEFAULT_TAG_STYLE, mergeWithDefaultTagStyle } from '@/lib/tags/styles'
import type { TagVisualStyle } from '@/lib/schemas/types'
import { TagBadge } from '@/components/tags/tag-badge'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { DeleteConfirmPopover } from '@/components/ui/DeleteConfirmPopover'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { useDraft } from '@/lib/hooks/use-draft'
import { GlyphEditor, glyphSvgRefusal } from '@/components/ui/glyph-editor'
import { compareTitles } from '@/lib/utils/title-sort'

interface TagUsageCount {
  characterTags: number
  chatTags: number
  connectionProfileTags: number
  imageProfileTags: number
  embeddingProfileTags: number
  fileTags: number
}

interface TagOption {
  id: string
  name: string
  quickHide?: boolean
  visualStyle?: TagVisualStyle | null
  _count?: TagUsageCount
  totalUsage?: number
}

const EMPTY_TAGS: TagOption[] = []

type TagPatch = { visualStyle?: TagVisualStyle | null; quickHide?: boolean }

/**
 * A tag's glyph: its emoji (saved when the field commits, on blur or Enter)
 * and its SVG (a local draft, saved when the box loses focus, a file is
 * chosen, or Clear) — never per keystroke, and never disabled while a save is
 * pending, which used to drop focus and the next character (#251).
 */
function TagGlyphField({
  emoji,
  svg,
  svgError,
  onCommit,
}: {
  emoji: string
  svg: string
  svgError: string | null
  onCommit: (patch: { emoji?: string | null; svg?: string | null }) => void
}) {
  const [svgDraft, setSvgDraft] = useDraft(svg)
  return (
    <GlyphEditor
      emoji={emoji}
      svg={svgDraft}
      svgError={svgError}
      previewSize="sm"
      onChange={(patch, { final }) => {
        if (patch.emoji !== undefined && patch.emoji !== emoji) onCommit({ emoji: patch.emoji || null })
        if (patch.svg === undefined) return
        setSvgDraft(patch.svg)
        if (final && patch.svg.trim() !== svg) onCommit({ svg: patch.svg.trim() || null })
      }}
    />
  )
}

export default function TagsTab() {
  const id = useId()
  const queryClient = useQueryClient()
  const [tagSaving, setTagSaving] = useState<string | null>(null)
  const [selectedTagId, setSelectedTagId] = useState('')
  const [quickHideSavingId, setQuickHideSavingId] = useState<string | null>(null)
  const [deleteConfirming, setDeleteConfirming] = useState<string | null>(null)
  // The server's refusal of a tag's SVG, shown under its box until the next edit.
  const [svgErrors, setSvgErrors] = useState<Record<string, string>>({})
  const colorDebounceTimers = useRef<Map<string, NodeJS.Timeout>>(new Map())
  // Colour edits waiting on the debounce, per tag. Only these fields are
  // pending; the rest of the style is read from the cache when the save goes
  // out, so a Bold ticked meanwhile is not overwritten by a stale copy (#251).
  const pendingColors = useRef<Map<string, Partial<TagVisualStyle>>>(new Map())

  // The shared tag list: the badges' styles and the quick-hide menu read the
  // same cache entry, so patching it here reaches them too.
  const { data, isLoading, error: loadError, refetch: mutateTags } = useTagsQuery<TagOption>()
  const tagOptions = data ?? EMPTY_TAGS

  /** Patch one tag in the cached list (the edits show at once; the server's answer follows). */
  const patchCachedTag = useCallback(
    (tagId: string, patch: Partial<TagOption>) => {
      queryClient.setQueryData<{ tags: TagOption[] }>(queryKeys.tags.list(), (prev) =>
        prev && { ...prev, tags: prev.tags.map((option) => (option.id === tagId ? { ...option, ...patch } : option)) },
      )
    },
    [queryClient],
  )

  const updateTagMutation = useMutation({
    mutationFn: ({ tagId, patch }: { tagId: string; patch: TagPatch }) =>
      apiFetch<{ tag: TagOption }>(`/api/v1/tags/${tagId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
  })
  const { mutateAsync: updateTagAsync } = updateTagMutation
  const deleteTagMutation = useMutation({
    mutationFn: (tagId: string) => apiFetch(`/api/v1/tags/${tagId}`, { method: 'DELETE' }),
  })
  const { mutateAsync: deleteTagAsync } = deleteTagMutation
  const deleting = deleteTagMutation.isPending

  /** The tag's style as the cache holds it right now (not as a render closed over it). */
  const currentStyleOf = useCallback(
    (tagId: string): TagVisualStyle | null | undefined =>
      queryClient.getQueryData<{ tags?: TagOption[] }>(queryKeys.tags.list())?.tags?.find((t) => t.id === tagId)
        ?.visualStyle,
    [queryClient],
  )

  /** Take a tag's pending colour edits off the debounce, to be sent now. */
  const takePendingColors = useCallback((tagId: string): Partial<TagVisualStyle> => {
    const timer = colorDebounceTimers.current.get(tagId)
    if (timer) clearTimeout(timer)
    colorDebounceTimers.current.delete(tagId)
    const pending = pendingColors.current.get(tagId) ?? {}
    pendingColors.current.delete(tagId)
    return pending
  }, [])

  const updateTagVisualStyle = useCallback(async (tagId: string, visualStyle: TagVisualStyle | null) => {
    setTagSaving(tagId)

    try {
      const { tag } = await updateTagAsync({ tagId, patch: { visualStyle } })

      // Keep the preview of any colour still waiting on its debounce.
      const pending = pendingColors.current.get(tagId)
      const saved = tag.visualStyle ?? null
      patchCachedTag(tagId, { visualStyle: saved && pending ? { ...saved, ...pending } : saved })

      setSvgErrors((prev) => {
        if (!(tagId in prev)) return prev
        const next = { ...prev }
        delete next[tagId]
        return next
      })
      showSuccessToast('Tag style saved')
    } catch (err) {
      const refusal = glyphSvgRefusal(err)
      if (refusal) {
        setSvgErrors((prev) => ({ ...prev, [tagId]: refusal }))
        // The refused SVG never landed: take the cached style back to the server's.
        void mutateTags()
      }
      showErrorToast(apiErrorMessage(err, 'An error occurred'))
    } finally {
      setTagSaving(null)
    }
  }, [updateTagAsync, patchCachedTag, mutateTags])

  const handleTagStyleFieldChange = useCallback((tagId: string, updates: Partial<TagVisualStyle>) => {
    if (!tagOptions.some(t => t.id === tagId)) return

    // An immediate save carries any colour still waiting on its debounce, so
    // the delayed one cannot land afterwards and undo this change (#251).
    const pending = takePendingColors(tagId)
    const newStyle: TagVisualStyle = {
      ...mergeWithDefaultTagStyle(currentStyleOf(tagId)),
      ...pending,
      ...updates,
    }

    // Update local state immediately for responsiveness
    patchCachedTag(tagId, { visualStyle: newStyle })

    // Persist to server
    updateTagVisualStyle(tagId, newStyle)
  }, [tagOptions, takePendingColors, currentStyleOf, patchCachedTag, updateTagVisualStyle])

  // Debounced handler for color picker changes to avoid toast spam while dragging
  const handleColorChange = useCallback((tagId: string, updates: Partial<TagVisualStyle>) => {
    if (!tagOptions.some(t => t.id === tagId)) return

    const pending = { ...pendingColors.current.get(tagId), ...updates }
    pendingColors.current.set(tagId, pending)

    // Update local state immediately for instant preview
    patchCachedTag(tagId, { visualStyle: { ...mergeWithDefaultTagStyle(currentStyleOf(tagId)), ...pending } })

    // Clear any existing debounce timer for this tag
    const existingTimer = colorDebounceTimers.current.get(tagId)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    // The save reads the tag's latest style when it fires and sends only the
    // colour fields merged into it.
    const timer = setTimeout(() => {
      const colors = takePendingColors(tagId)
      updateTagVisualStyle(tagId, { ...mergeWithDefaultTagStyle(currentStyleOf(tagId)), ...colors })
    }, 500)

    colorDebounceTimers.current.set(tagId, timer)
  }, [tagOptions, currentStyleOf, takePendingColors, patchCachedTag, updateTagVisualStyle])

  // Clean up debounce timers on unmount
  useEffect(() => {
    const timers = colorDebounceTimers.current
    return () => {
      timers.forEach(timer => clearTimeout(timer))
    }
  }, [])

  const handleRemoveTagStyle = useCallback((tagId: string) => {
    // Remove visual style by setting it to null; a pending colour goes with it
    takePendingColors(tagId)
    updateTagVisualStyle(tagId, null)
  }, [takePendingColors, updateTagVisualStyle])

  const handleAddTagStyle = useCallback(() => {
    if (!selectedTagId) return

    // Add default style to the selected tag
    updateTagVisualStyle(selectedTagId, { ...DEFAULT_TAG_STYLE })
    setSelectedTagId('')
  }, [selectedTagId, updateTagVisualStyle])

  const handleQuickHideToggle = useCallback(
    async (tagId: string, nextValue: boolean) => {
      setQuickHideSavingId(tagId)
      try {
        const { tag } = await updateTagAsync({ tagId, patch: { quickHide: nextValue } })
        patchCachedTag(tagId, { quickHide: tag.quickHide })
        showSuccessToast('Quick-hide setting saved')
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to update quick-hide')
        console.error('Error toggling quick-hide', { error: message })
        showErrorToast(message)
      } finally {
        setQuickHideSavingId(current => (current === tagId ? null : current))
      }
    },
    [updateTagAsync, patchCachedTag]
  )

  const handleDeleteTag = useCallback(async (tagId: string) => {
    try {
      await deleteTagAsync(tagId)

      showSuccessToast('Tag deleted')
      setDeleteConfirming(null)

      // Every reader of the tag list refreshes from the one entry
      await mutateTags()
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Failed to delete tag'))
    }
  }, [deleteTagAsync, mutateTags])

  // Tags that have a visual style defined
  const tagsWithStyles = useMemo(
    () => tagOptions.filter((tag) => tag.visualStyle !== null && tag.visualStyle !== undefined),
    [tagOptions]
  )

  // Tags that don't have a visual style yet
  const availableForStyling = useMemo(
    () => tagOptions.filter((tag) => tag.visualStyle === null || tag.visualStyle === undefined),
    [tagOptions]
  )

  if (isLoading) {
    return (
      <div className="qt-loading-state">
        <div className="qt-text-secondary">Loading settings...</div>
      </div>
    )
  }

  if (loadError && !data) {
    return (
      <ErrorAlert
        message={apiErrorMessage(loadError, 'The tags could not be loaded.')}
        onRetry={() => void mutateTags()}
      />
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="qt-heading-3 mb-4">Tag Appearance</h2>
        <p className="qt-text-secondary mb-4">
          Map tags to custom emojis, SVG icons and colors. Tags without a custom style use the default gray border/background and show only the tag name.
        </p>

        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px]">
              <label className="qt-label mb-1" htmlFor={`${id}-style-tag`}>
                Tag
              </label>
              <select
                id={`${id}-style-tag`}
                value={selectedTagId}
                onChange={(e) => setSelectedTagId(e.target.value)}
                disabled={tagSaving !== null || availableForStyling.length === 0}
                className="qt-select w-full"
              >
                <option value="">Select a tag</option>
                {availableForStyling.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={handleAddTagStyle}
              disabled={!selectedTagId || tagSaving !== null}
              className="qt-button-primary"
            >
              Add Style
            </button>
          </div>

          {tagsWithStyles.length > 0 ? (
            <div className="grid gap-4 grid-cols-1 landscape:grid-cols-3 lg:grid-cols-4">
              {tagsWithStyles.map((tag) => {
                const label = tag.name
                const mergedStyle = mergeWithDefaultTagStyle(tag.visualStyle)
                const quickHideEnabled = Boolean(tag.quickHide)
                const isSaving = tagSaving === tag.id

                return (
                  <div key={tag.id} className="border qt-border-default rounded-lg p-4 qt-bg-card qt-shadow-sm flex flex-col">
                    <div className="flex-1">
                      <div className="qt-text-primary">{label}</div>
                      <div className="qt-text-xs mt-2">Preview:</div>
                      <div className="mt-2 mb-4">
                        <TagBadge tag={{ id: tag.id, name: label }} styleOverride={mergedStyle} />
                      </div>
                    </div>

                    <div className="space-y-3">
                      <TagGlyphField
                        emoji={mergedStyle.emoji ?? ''}
                        svg={mergedStyle.svg ?? ''}
                        svgError={svgErrors[tag.id] ?? null}
                        onCommit={(patch) => handleTagStyleFieldChange(tag.id, patch)}
                      />

                      <div className="space-y-2 pt-1">
                        <label className="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            checked={mergedStyle.emojiOnly ?? false}
                            onChange={(e) => handleTagStyleFieldChange(tag.id, { emojiOnly: e.target.checked })}
                            disabled={isSaving || !(mergedStyle.emoji || mergedStyle.svg)}
                            className="qt-checkbox"
                          />
                          <span>Show icon only</span>
                        </label>

                        <label className="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            checked={mergedStyle.bold ?? false}
                            onChange={(e) => handleTagStyleFieldChange(tag.id, { bold: e.target.checked })}
                            disabled={isSaving}
                            className="qt-checkbox"
                          />
                          <span className="font-bold">Bold</span>
                        </label>

                        <label className="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            checked={mergedStyle.italic ?? false}
                            onChange={(e) => handleTagStyleFieldChange(tag.id, { italic: e.target.checked })}
                            disabled={isSaving}
                            className="qt-checkbox"
                          />
                          <span className="italic">Italic</span>
                        </label>

                        <label className="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            checked={mergedStyle.strikethrough ?? false}
                            onChange={(e) => handleTagStyleFieldChange(tag.id, { strikethrough: e.target.checked })}
                            disabled={isSaving}
                            className="qt-checkbox"
                          />
                          <span className="line-through">Strikethrough</span>
                        </label>

                        <div className="pt-2 mt-2 border-t border-dashed qt-border-default">
                          <label className="flex items-center gap-2 qt-text-label qt-text">
                            <input
                              type="checkbox"
                              checked={quickHideEnabled}
                              onChange={(e) => handleQuickHideToggle(tag.id, e.target.checked)}
                              disabled={quickHideSavingId === tag.id}
                              className="qt-checkbox"
                            />
                            <span>Enable quick-hide button</span>
                          </label>
                          <p className="qt-text-xs mt-1">
                            Adds this tag to the navbar quick-hide controls.
                          </p>
                        </div>
                      </div>

                      <label className="block qt-text-label qt-text">
                        Border + Font Color
                        <input
                          type="color"
                          value={mergedStyle.foregroundColor}
                          onChange={(e) => handleColorChange(tag.id, { foregroundColor: e.target.value })}
                          disabled={isSaving}
                          className="qt-input mt-1 block h-10 w-full"
                        />
                      </label>

                      <label className="block qt-text-label qt-text">
                        Background Color
                        <input
                          type="color"
                          value={mergedStyle.backgroundColor}
                          onChange={(e) => handleColorChange(tag.id, { backgroundColor: e.target.value })}
                          disabled={isSaving}
                          className="qt-input mt-1 block h-10 w-full"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() => handleRemoveTagStyle(tag.id)}
                        disabled={isSaving}
                        className="w-full px-3 py-1.5 text-sm rounded-md qt-text-destructive border qt-border-destructive/30 hover:qt-bg-destructive/10 disabled:opacity-50"
                      >
                        Remove Style
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="qt-text-small border qt-border-default rounded-lg p-4 border-dashed">
              No custom tag styles yet. Select a tag above to add an emoji and colors.
            </div>
          )}
        </div>
      </div>

      {/* Tag Management Section */}
      <div>
        <h2 className="qt-heading-3 mb-4">Tag Management</h2>
        <p className="qt-text-secondary mb-4">
          View all tags and their usage across your workspace. Delete tags you no longer need — they will be removed from all entities that use them.
        </p>

        {tagOptions.length > 0 ? (
          <div className="border qt-border-default rounded-lg divide-y qt-divide-default">
            {[...tagOptions].sort((a, b) => compareTitles(a.name, b.name)).map((tag) => {
              const usage = tag.totalUsage ?? 0

              return (
                <div key={tag.id} className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <TagBadge tag={{ id: tag.id, name: tag.name }} />
                    <span className="text-sm qt-text-secondary whitespace-nowrap">
                      {usage > 0 ? `Used ${usage} time${usage !== 1 ? 's' : ''}` : 'Unused'}
                    </span>
                  </div>
                  <div className="relative flex-shrink-0 ml-3">
                    <button
                      type="button"
                      onClick={() => setDeleteConfirming(deleteConfirming === tag.id ? null : tag.id)}
                      disabled={deleting}
                      className="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                      aria-label={`Delete tag ${tag.name}`}
                      aria-expanded={deleteConfirming === tag.id}
                    >
                      Delete
                    </button>
                    <DeleteConfirmPopover
                      isOpen={deleteConfirming === tag.id}
                      onCancel={() => setDeleteConfirming(null)}
                      onConfirm={() => handleDeleteTag(tag.id)}
                      message={usage > 0
                        ? `Delete "${tag.name}"? It will be removed from ${usage} item${usage !== 1 ? 's' : ''}.`
                        : `Delete "${tag.name}"?`}
                      confirmLabel="Delete tag"
                      isDeleting={deleting}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="qt-text-small border qt-border-default rounded-lg p-4 border-dashed">
            No tags exist yet. Tags are created when you assign them to characters, profiles, or other content.
          </div>
        )}
      </div>
    </div>
  )
}
