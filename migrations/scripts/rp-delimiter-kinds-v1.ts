/**
 * Migration: Roleplay Delimiter Kinds
 *
 * Adds a `kind` discriminant to every delimiter entry in `roleplay_templates`
 * so the formatting system models "wrap" vs "line prefix" (and, going forward,
 * user-authored "tag prefix") explicitly instead of inferring prefix-ness from
 * an empty close delimiter.
 *
 * Per delimiter:
 *   - `[marker, '']` (an empty close) → { kind: 'linePrefix', marker }
 *   - a string, or `[open, close]` with a non-empty close → { kind: 'wrap', delimiters }
 *
 * No existing entry becomes a `tagPrefix` — that kind is a user-authored
 * capability only. `renderingPatterns` are then regenerated from the migrated
 * delimiters (via the single-source-of-truth `generateRenderingPatterns`), so
 * line-prefix rules pick up their `scope: 'line'` marker.
 *
 * Only derived patterns are regenerated. Before this change the API stored
 * whatever `renderingPatterns` a caller or an import supplied, verbatim, so
 * a template can carry patterns its delimiters do not produce. A row's
 * patterns are replaced when it has none, or when they are exactly what the
 * old generator made from its old delimiters (`legacyGeneratedPatterns`, a
 * frozen copy of that generator). Anything else was written by hand and is
 * kept as it is (#754).
 *
 * Built-in templates are re-seeded from `BUILT_IN_TEMPLATES` on every startup,
 * so this migration only needs to fix user-authored rows; the built-in seeds
 * were updated to the new shape in the same change.
 *
 * Migration ID: rp-delimiter-kinds-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import { generateRenderingPatterns } from '@/lib/chat/annotations';
import { escapeRegex } from '@/lib/utils/regex';
import type { TemplateDelimiter, NarrationDelimiters } from '@/lib/schemas/template.types';

/** A pre-migration delimiter entry (no `kind`). */
interface LegacyDelimiter {
  name?: string;
  buttonName?: string;
  delimiters?: string | [string, string];
  style?: string;
}

/** Classify a single legacy delimiter into a kind-tagged delimiter. Pass through
 *  anything that already carries a `kind`. Returns null for unusable entries. */
function classifyDelimiter(entry: unknown): TemplateDelimiter | null {
  if (!entry || typeof entry !== 'object') return null;
  if ('kind' in entry) return entry as TemplateDelimiter; // already migrated

  const d = entry as LegacyDelimiter;
  const name = (d.name || '').trim();
  const buttonName = (d.buttonName || '').trim();
  const style = (d.style || 'qt-chat-narration').trim() || 'qt-chat-narration';
  if (!name || !buttonName) return null;

  // A tuple with an empty close is a line-start marker (e.g. ['// ', '']).
  if (Array.isArray(d.delimiters) && d.delimiters[1] === '' && d.delimiters[0]) {
    return { kind: 'linePrefix', name, buttonName, marker: d.delimiters[0], style };
  }

  // Everything else is a wrap delimiter (string ⇒ same open/close; tuple ⇒ pair).
  return {
    kind: 'wrap',
    name,
    buttonName,
    delimiters: d.delimiters ?? '',
    style,
  };
}

/** A stored rendering pattern, as far as comparing two of them goes. */
interface StoredPattern {
  pattern?: unknown;
  className?: unknown;
  flags?: unknown;
}

/** The regex the pre-4.7 generator built for one open/close pair. Frozen: do not update. */
function legacyDelimiterPattern(prefix: string, suffix: string): { regex: string; flags?: string } | null {
  if (!prefix && !suffix) return null;
  if (prefix && !suffix) {
    return { regex: `^${escapeRegex(prefix)}.+$`, flags: 'm' };
  }
  const escapedPrefix = escapeRegex(prefix);
  const escapedSuffix = escapeRegex(suffix);
  if (prefix === suffix) {
    return {
      regex: `(?<!${escapedPrefix})${escapedPrefix}[^${escapedPrefix}]+${escapedSuffix}(?!${escapedSuffix})`,
    };
  }
  const linkExclusion = suffix === ']' ? '(?!\\()' : '';
  return { regex: `${escapedPrefix}[^${escapedSuffix}]+${escapedSuffix}${linkExclusion}` };
}

/** The open and close of an entry, kind-tagged or not, as the old generator read them. */
function openAndClose(entry: unknown): { prefix: string; suffix: string; style: unknown } | null {
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as { kind?: string; marker?: unknown; delimiters?: unknown; style?: unknown };
  if (e.kind === 'linePrefix') {
    return typeof e.marker === 'string' ? { prefix: e.marker, suffix: '', style: e.style } : null;
  }
  if (typeof e.delimiters === 'string') return { prefix: e.delimiters, suffix: e.delimiters, style: e.style };
  if (Array.isArray(e.delimiters) && typeof e.delimiters[0] === 'string' && typeof e.delimiters[1] === 'string') {
    return { prefix: e.delimiters[0], suffix: e.delimiters[1], style: e.style };
  }
  return null;
}

/**
 * What the pre-4.7 `generateRenderingPatterns` made from a template's
 * delimiters and narration delimiters. A frozen copy of that generator, kept
 * to recognise patterns it produced; it must go on giving exactly what it
 * gave then.
 */
export function legacyGeneratedPatterns(delimiters: unknown[], narration: unknown): StoredPattern[] {
  const patterns: StoredPattern[] = [];
  const seen = new Set<string>();
  const add = (prefix: string, suffix: string, className: unknown): void => {
    const key = `${prefix}|${suffix}`;
    if (seen.has(key)) return;
    seen.add(key);
    const built = legacyDelimiterPattern(prefix, suffix);
    if (built) patterns.push({ pattern: built.regex, className, ...(built.flags ? { flags: built.flags } : {}) });
  };
  for (const entry of delimiters) {
    const pair = openAndClose(entry);
    if (pair) add(pair.prefix, pair.suffix, pair.style);
  }
  if (typeof narration === 'string') add(narration, narration, 'qt-chat-narration');
  else if (Array.isArray(narration) && typeof narration[0] === 'string' && typeof narration[1] === 'string') {
    add(narration[0], narration[1], 'qt-chat-narration');
  }
  return patterns;
}

/** Whether two pattern lists say the same thing: same regex, class and flags, in the same order. */
function samePatterns(a: StoredPattern[], b: StoredPattern[]): boolean {
  if (a.length !== b.length) return false;
  const flagsOf = (p: StoredPattern): string => (typeof p.flags === 'string' ? p.flags : '');
  return a.every((p, i) => p.pattern === b[i].pattern && p.className === b[i].className && flagsOf(p) === flagsOf(b[i]));
}

export const rpDelimiterKindsMigration: Migration = {
  id: 'rp-delimiter-kinds-v1',
  description: 'Add a kind discriminant (wrap/linePrefix) to roleplay-template delimiters and regenerate rendering patterns',
  introducedInVersion: '4.7.0',
  dependsOn: ['migrate-plugin-templates-to-native-v1', 'add-narration-delimiters-field-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('roleplay_templates')) return false;

    const db = getSQLiteDatabase();
    const rows = db.prepare('SELECT delimiters FROM "roleplay_templates"').all() as Array<{ delimiters: string | null }>;
    // Run if any row has at least one delimiter entry lacking `kind`.
    for (const row of rows) {
      if (!row.delimiters) continue;
      try {
        const parsed = JSON.parse(row.delimiters);
        if (Array.isArray(parsed) && parsed.some((d) => d && typeof d === 'object' && !('kind' in d))) {
          return true;
        }
      } catch {
        // Unparseable JSON — leave it for the run() try/catch to skip.
      }
    }
    return false;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      const rows = db.prepare(
        'SELECT id, delimiters, narrationDelimiters, renderingPatterns FROM "roleplay_templates"',
      ).all() as Array<{ id: string; delimiters: string | null; narrationDelimiters: string | null; renderingPatterns: string | null }>;

      const update = db.prepare(
        'UPDATE "roleplay_templates" SET delimiters = ?, renderingPatterns = ?, updatedAt = ? WHERE id = ?',
      );

      const updateDelimitersOnly = db.prepare(
        'UPDATE "roleplay_templates" SET delimiters = ?, updatedAt = ? WHERE id = ?',
      );

      let itemsAffected = 0;
      let customPatternsKept = 0;

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        reportProgress(i + 1, rows.length, 'templates');

        let legacy: unknown[];
        try {
          legacy = row.delimiters ? JSON.parse(row.delimiters) : [];
        } catch {
          continue; // skip unparseable rows untouched
        }
        if (!Array.isArray(legacy)) continue;

        // Only touch rows that actually carry a kind-less entry.
        const needsMigration = legacy.some((d) => d && typeof d === 'object' && !('kind' in d));
        if (!needsMigration) continue;

        const migrated = legacy
          .map(classifyDelimiter)
          .filter((d): d is TemplateDelimiter => d !== null);

        // Regenerate rendering patterns from the migrated delimiters so line
        // prefixes gain scope: 'line'. Parse narrationDelimiters (JSON string).
        let narration: NarrationDelimiters | undefined;
        try {
          narration = row.narrationDelimiters ? JSON.parse(row.narrationDelimiters) : undefined;
        } catch {
          narration = undefined;
        }
        // Patterns the old generator did not make from these delimiters were
        // written by hand (through the API or an import): keep them.
        let stored: StoredPattern[] = [];
        try {
          const parsed: unknown = row.renderingPatterns ? JSON.parse(row.renderingPatterns) : [];
          if (Array.isArray(parsed)) stored = parsed.filter((p) => p && typeof p === 'object') as StoredPattern[];
        } catch {
          stored = [];
        }
        const derived = stored.length === 0 || samePatterns(stored, legacyGeneratedPatterns(legacy, narration));

        if (derived) {
          const patterns = generateRenderingPatterns(migrated, narration);
          update.run(
            JSON.stringify(migrated),
            JSON.stringify(patterns),
            new Date().toISOString(),
            row.id,
          );
        } else {
          updateDelimitersOnly.run(JSON.stringify(migrated), new Date().toISOString(), row.id);
          customPatternsKept++;
          logger.info('Kept a template\'s hand-written rendering patterns', {
            context: 'migration.rp-delimiter-kinds',
            templateId: row.id,
          });
        }
        itemsAffected++;
      }

      const durationMs = Date.now() - startTime;

      logger.info('Migrated roleplay-template delimiters to kind discriminant', {
        context: 'migration.rp-delimiter-kinds',
        itemsAffected,
        customPatternsKept,
        totalRows: rows.length,
        durationMs,
      });

      return {
        id: 'rp-delimiter-kinds-v1',
        success: true,
        itemsAffected,
        message: `Tagged delimiters with kind across ${itemsAffected} template(s)` +
          (customPatternsKept > 0 ? `; kept the hand-written rendering patterns of ${customPatternsKept}` : ''),
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to migrate roleplay-template delimiter kinds', {
        context: 'migration.rp-delimiter-kinds',
        error: errorMessage,
      });

      return {
        id: 'rp-delimiter-kinds-v1',
        success: false,
        itemsAffected: 0,
        message: 'Failed to migrate roleplay-template delimiter kinds',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
