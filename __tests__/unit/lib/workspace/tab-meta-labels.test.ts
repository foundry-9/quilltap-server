/**
 * @jest-environment node
 *
 * The label table (docs/developer/features/complete/refactor-4-17-dialogs-feedback-wording.md
 * §5.5, owner decision 15): one row per tab kind, the title is the plain label
 * with the house name after it, the rail reads its destination text from the
 * table, and every `help` slug names a page in `help/`.
 */

import fs from 'fs'
import path from 'path'
import {
  DEFAULT_TAB_META,
  TITLE_SEPARATOR,
  defaultTabMeta,
  entityTabTitle,
  settingsTabTitle,
  browserTitle,
  VIEW_TITLED_TAB_KINDS,
  isViewTitledTab,
} from '@/lib/workspace/tab-meta'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'
import { TAB_KINDS, type TabKind } from '@/lib/workspace/types'
import { NAV_ITEMS } from '@/lib/navigation/registry'

const HELP_DIR = path.join(process.cwd(), 'help')

/** §5.5's table as written: label, house name, help slug. */
const TABLE: Partial<Record<TabKind, { label: string; houseName?: string; help?: string }>> = {
  home: { label: 'Home', help: 'homepage' },
  aurora: { label: 'Characters', houseName: 'Aurora', help: 'characters' },
  'salon-list': { label: 'Chats', houseName: 'The Salon', help: 'chats' },
  scenarios: { label: 'Scenarios', help: 'general-scenarios' },
  brahma: { label: 'Console', houseName: 'Brahma', help: 'brahma-console' },
  wardrobe: { label: 'Wardrobe', help: 'wardrobe' },
  inventory: { label: 'Inventory', help: 'inventory' },
  atlas: { label: 'Atlas', help: 'atlas' },
  'custom-tools': { label: 'Custom Tools', houseName: "Pascal's Workbench", help: 'pascals-workbench' },
  prospero: { label: 'Projects', houseName: 'Prospero', help: 'projects' },
  files: { label: 'Files', help: 'files' },
  photos: { label: 'My Photos', help: 'photo-gallery' },
  scriptorium: { label: 'The Scriptorium', help: 'mount-points' },
  'search-replace': { label: 'Search & Replace', help: 'search-and-replace' },
  'generate-image': { label: 'Generate Image' },
  'theme-editor': { label: 'Theme Editor', houseName: "Calliope's Atelier", help: 'theme-editor' },
  'theme-specimens': { label: 'Theme Gallery', houseName: "Calliope's Specimens", help: 'theme-editor' },
  settings: { label: 'Settings', houseName: 'The Foundry', help: 'settings' },
  profile: { label: 'Profile', help: 'profile' },
  about: { label: 'About' },
  // Unchanged rows (§5.5: "keep their titles").
  'character-new': { label: 'New Character' },
  'settings-wizard': { label: 'Provider Setup' },
  'document-standalone': { label: 'Document' },
}

describe('the label table', () => {
  it('has a row for every tab kind, and nothing else', () => {
    expect(Object.keys(DEFAULT_TAB_META).sort()).toEqual([...TAB_KINDS].sort())
    for (const kind of TAB_KINDS) {
      const row = DEFAULT_TAB_META[kind]
      expect(row.label.trim()).not.toBe('')
      expect(row.icon.trim()).not.toBe('')
    }
  })

  it('titles each row by the rule: the label, then the house name', () => {
    expect(TITLE_SEPARATOR).toBe(' · ')
    for (const kind of TAB_KINDS) {
      const { label, houseName, title } = DEFAULT_TAB_META[kind]
      expect(title).toBe(houseName ? `${label} · ${houseName}` : label)
    }
  })

  it.each(Object.entries(TABLE))('holds §5.5 for %s', (kind, expected) => {
    const row = DEFAULT_TAB_META[kind as TabKind]
    expect({ label: row.label, houseName: row.houseName, help: row.help }).toEqual({
      label: expected.label,
      houseName: expected.houseName,
      help: expected.help,
    })
  })

  it('gives the rail every destination label from the table', () => {
    const destinations = NAV_ITEMS.filter((item) => item.target.type === 'destination')
    expect(destinations.length).toBeGreaterThanOrEqual(18)
    for (const item of destinations) {
      if (item.target.type !== 'destination') continue
      expect([item.id, item.label]).toEqual([item.id, DEFAULT_TAB_META[item.target.tabKind].label])
    }
  })

  it('names rail rows plainly where they were house names', () => {
    const label = (id: string) => NAV_ITEMS.find((item) => item.id === id)?.label
    expect(label('brahma')).toBe('Console')
    expect(label('atlas')).toBe('Atlas')
    expect(label('custom-tools')).toBe('Custom Tools')
    expect(label('atelier')).toBe('Theme Editor')
  })

  it('points every help slug at a page in help/', () => {
    const slugs = TAB_KINDS.map((kind) => DEFAULT_TAB_META[kind].help).filter((s): s is string => Boolean(s))
    expect(slugs.length).toBeGreaterThan(10)
    for (const slug of slugs) {
      expect([slug, fs.existsSync(path.join(HELP_DIR, `${slug}.md`))]).toEqual([slug, true])
    }
  })
})

describe('titles built from the table', () => {
  it('titles a settings deep link "Settings · <group>" and a bare one "Settings · The Foundry"', () => {
    expect(settingsTabTitle({ group: 'connections' })).toBe('Settings · Connections')
    expect(defaultTabMeta('settings', { group: 'connections' }).title).toBe('Settings · Connections')
    expect(defaultTabMeta('settings').title).toBe('Settings · The Foundry')
  })

  it('falls back to the table for an entity with no name', () => {
    expect(entityTabTitle('custom-tools', null)).toBe("Custom Tools · Pascal's Workbench")
    expect(entityTabTitle('custom-tools', 'Dice roller')).toBe('Dice roller')
    expect(entityTabTitle('salon', '')).toBe('Conversation')
  })

  it('puts the tab title first in the browser title', () => {
    expect(browserTitle({ kind: 'settings', title: DEFAULT_TAB_META.settings.title })).toBe(
      'Settings · The Foundry — Quilltap',
    )
  })
})

describe('which tabs their views name', () => {
  /** Kinds named by a view: `useTabTitle(… entityTabTitle('<kind>' …)` or `setTabTitle(…, entityTabTitle('<kind>' …)`. */
  const PUSH = /\b(?:useTabTitle|setTabTitle)\([^;]*?entityTabTitle\(\s*'([a-z-]+)'/g

  const pushed = new Set<string>()
  beforeAll(() => {
    for (const file of readSourceFiles({ roots: ['lib', 'app', 'components', 'hooks'] })) {
      for (const m of stripComments(file.text).matchAll(PUSH)) pushed.add(m[1])
    }
  })

  it('lists every kind a view names, and only those (custom-tools is the mixed one)', () => {
    expect(pushed.size).toBeGreaterThanOrEqual(5)
    expect([...pushed].sort()).toEqual([...VIEW_TITLED_TAB_KINDS, 'custom-tools'].sort())
  })

  it('treats a Workbench tab as view-named only while it holds a tool', () => {
    expect(isViewTitledTab({ kind: 'custom-tools', payload: { mountPointId: 'm', path: 'Tools/a.tool.json' } })).toBe(true)
    expect(isViewTitledTab({ kind: 'custom-tools', payload: undefined })).toBe(false)
    expect(isViewTitledTab({ kind: 'custom-tools', payload: { create: true } })).toBe(false)
    expect(isViewTitledTab({ kind: 'settings', payload: undefined })).toBe(false)
  })
})
