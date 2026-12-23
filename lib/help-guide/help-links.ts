/**
 * The links a help chat offers: what each is called, and which of them name a
 * kind of thing (`/aurora/:id`) rather than one, so the reader must choose
 * first. Shared by the React and Angular help dialogs.
 *
 * @module lib/help-guide/help-links
 */

import { getSettingsCard, getSettingsGroup, resolveSettingsHref } from '@/lib/settings/registry'

export interface NavigationLink {
  url: string
  label: string
}

/**
 * Generate a human-readable label from a Quilltap internal URL.
 * e.g., "/settings?section=uncensored-desk" → "Settings → Moderation → The Uncensored Desk"
 */
export function labelFromUrl(url: string): string {
  const [path, query] = url.split('?')

  // Settings addresses (new or legacy) are named by the registry: the group,
  // then the card when one is addressed.
  const settingsLink = resolveSettingsHref(url)
  if (settingsLink) {
    const group = getSettingsGroup(settingsLink.group)
    const card = getSettingsCard(settingsLink.card)
    return ['Settings', group?.title, card?.title].filter(Boolean).join(' → ')
  }

  const pathNames: Record<string, string> = {
    '/settings': 'Settings',
    '/aurora': 'Characters',
    '/salon': 'Chats',
    '/prospero': 'Projects',
    '/profile': 'Profile',
    '/files': 'Files',
    '/setup': 'Setup',
  }

  const basePath = Object.keys(pathNames).find(p => path.startsWith(p))
  let label = basePath ? pathNames[basePath] : path

  if (query) {
    const params = new URLSearchParams(query)
    const tab = params.get('tab')
    const section = params.get('section')
    if (tab) {
      label += ` → ${tab.charAt(0).toUpperCase() + tab.slice(1).replace(/-/g, ' ')}`
    }
    if (section) {
      label += ` → ${section.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}`
    }
  }

  return label
}

/** Maps URL param patterns to their entity type and API source */
interface ParamRoute {
  /** Regex that matches the full URL and captures the param position */
  pattern: RegExp
  /** Human-readable entity type for the picker title */
  entityLabel: string
  /** Which list the picker offers (characters and projects ride their entity hooks) */
  source: 'characters' | 'chats' | 'projects'
  /** How to extract label + id from each item */
  getLabel: (item: Record<string, unknown>) => string
  getId: (item: Record<string, unknown>) => string
  /** Replace param in original URL template with real id */
  buildUrl: (urlTemplate: string, id: string) => string
}

const PARAM_ROUTES: ParamRoute[] = [
  {
    pattern: /^\/aurora\/:id(\/|\?|$)/,
    entityLabel: 'Character',
    source: 'characters',
    getLabel: (item) => (item.name as string) || 'Unnamed',
    getId: (item) => item.id as string,
    buildUrl: (tpl, id) => tpl.replace(':id', id),
  },
  {
    pattern: /^\/salon\/:id(\/|\?|$)/,
    entityLabel: 'Chat',
    source: 'chats',
    getLabel: (item) => (item.title as string) || 'Untitled chat',
    getId: (item) => item.id as string,
    buildUrl: (tpl, id) => tpl.replace(':id', id),
  },
  {
    pattern: /^\/prospero\/:id(\/|\?|$)/,
    entityLabel: 'Project',
    source: 'projects',
    getLabel: (item) => (item.name as string) || 'Unnamed project',
    getId: (item) => item.id as string,
    buildUrl: (tpl, id) => tpl.replace(':id', id),
  },
]

/**
 * Check whether a URL contains parameterised segments that need resolution.
 */
export function hasParamSegments(url: string): boolean {
  return PARAM_ROUTES.some(r => r.pattern.test(url))
}

/**
 * Find the matching route config for a parameterised URL.
 */
export function findParamRoute(url: string): ParamRoute | null {
  return PARAM_ROUTES.find(r => r.pattern.test(url)) || null
}
