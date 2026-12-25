/**
 * Text Replacement Rules Repository
 *
 * Backend-agnostic repository for the global list of user-defined word-boundary
 * text replacements (Layer 1.5 of the composer spellcheck/autocorrect plan).
 *
 * Single-user model — no userId scoping. Conflict detection on
 * `(fromText, caseSensitive)` happens here; the route translates the typed
 * error to a 409.
 *
 * The rules are a settings read (`queryKeys.settings.textReplacements`), so
 * every write that changes them publishes the `settings` realtime topic
 * (#1064).
 */

import { logger } from '@/lib/logger';
import {
  TextReplacementRule,
  TextReplacementRuleSchema,
  TextReplacementRuleInput,
} from '@/lib/schemas/text-replacement.types';
import { publishRealtime } from '@/lib/realtime/bus';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { runAtomicallyOnMainDb } from './main-db';
import { documentToRow } from '../backends/sqlite/json-columns';
import type { TypedQueryFilter } from '../interfaces';

/**
 * Thrown when a create or update would produce a duplicate `(fromText,
 * caseSensitive)` pair. The route maps this to HTTP 409.
 */
export class TextReplacementRuleConflictError extends Error {
  constructor(public readonly fromText: string, public readonly caseSensitive: boolean) {
    super(
      `A ${caseSensitive ? 'case-sensitive' : 'case-insensitive'} rule for ` +
        `"${fromText}" already exists`,
    );
    this.name = 'TextReplacementRuleConflictError';
  }
}

export interface ListOptions {
  /** When true, omit rules with `enabled = false`. */
  enabledOnly?: boolean;
}

export class TextReplacementRulesRepository extends AbstractBaseRepository<TextReplacementRule> {
  constructor() {
    super('text_replacement_rules', TextReplacementRuleSchema);
  }

  // ============================================================================
  // List
  // ============================================================================

  async list(options: ListOptions = {}): Promise<TextReplacementRule[]> {
    return this.safeQuery(
      async () => {
        const all = await this._findAll();
        const filtered = options.enabledOnly ? all.filter((r) => r.enabled) : all;
        return filtered.sort((a, b) => {
          if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
          return a.createdAt.localeCompare(b.createdAt);
        });
      },
      'Error listing text replacement rules',
      {},
      [],
    );
  }

  // ============================================================================
  // Create / Update / Delete with conflict detection
  // ============================================================================

  async create(
    data: Omit<TextReplacementRule, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions,
  ): Promise<TextReplacementRule> {
    return this.safeQuery(
      async () => {
        await this.assertNoConflict(data.fromText, data.caseSensitive, null);
        const created = await this._create(data, options);
        this.announce('created');
        return created;
      },
      'Error creating text replacement rule',
      { fromText: data.fromText, caseSensitive: data.caseSensitive },
    );
  }

  async update(
    id: string,
    data: Partial<TextReplacementRule>,
  ): Promise<TextReplacementRule | null> {
    return this.safeQuery(
      async () => {
        const updateData = { ...data };
        delete updateData.id;

        // Strict: a failed read must not answer "no such rule" (a 404).
        const existing = await this.findOneByFilterOrThrow({ id } as TypedQueryFilter<TextReplacementRule>);
        if (!existing) return null;

        const nextFromText = updateData.fromText ?? existing.fromText;
        const nextCaseSensitive = updateData.caseSensitive ?? existing.caseSensitive;
        if (
          nextFromText !== existing.fromText ||
          nextCaseSensitive !== existing.caseSensitive
        ) {
          await this.assertNoConflict(nextFromText, nextCaseSensitive, id);
        }

        const updated = await this._update(id, updateData);
        if (updated) this.announce('updated');
        return updated;
      },
      'Error updating text replacement rule',
      { ruleId: id },
    );
  }

  async delete(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const deleted = await this._delete(id);
        if (deleted) this.announce('deleted');
        return deleted;
      },
      'Error deleting text replacement rule',
      { ruleId: id },
      false,
    );
  }

  /**
   * Replace the entire rule list in one shot (used by the import path). Drops
   * everything currently stored and inserts the supplied rules. Conflicts
   * within the input are detected, and every new row is validated, before
   * any writes happen; the delete and the inserts then run in one
   * transaction, so a failure part-way leaves the old list as it was rather
   * than half-replaced or doubled (#413).
   */
  async bulkReplace(rules: TextReplacementRuleInput[]): Promise<TextReplacementRule[]> {
    return this.safeQuery(
      async () => {
        const seen = new Map<string, true>();
        for (const r of rules) {
          const key = `${r.caseSensitive ? '|cs|' : '|ci|'}${
            r.caseSensitive ? r.fromText : r.fromText.toLowerCase()
          }`;
          if (seen.has(key)) {
            throw new TextReplacementRuleConflictError(r.fromText, r.caseSensitive);
          }
          seen.set(key, true);
        }

        // Each rule a millisecond after the last, so the list reads back in
        // the order given among rules that share a sortOrder.
        const base = Date.now();
        const created = rules.map((r, i) => {
          const at = new Date(base + i).toISOString();
          return this.validate({ ...r, id: this.generateId(), createdAt: at, updatedAt: at });
        });

        // Ensures the table exists before the raw transaction.
        await this.getCollection();
        const before = runAtomicallyOnMainDb('Text replacement rules', (db) => {
          const { count } = db
            .prepare(`SELECT COUNT(*) AS count FROM "${this.collectionName}"`)
            .get() as { count: number };
          db.prepare(`DELETE FROM "${this.collectionName}"`).run();
          for (const rule of created) {
            const row = documentToRow(this.toPersistedRow(rule) as unknown as Record<string, unknown>);
            const columns = Object.keys(row);
            db.prepare(
              `INSERT INTO "${this.collectionName}" (${columns.map((c) => `"${c}"`).join(', ')}) ` +
                `VALUES (${columns.map(() => '?').join(', ')})`,
            ).run(...Object.values(row));
          }
          return count;
        });

        logger.info('Text replacement rules bulk-replaced', {
          before,
          after: created.length,
        });
        if (before > 0 || created.length > 0) this.announce('replaced');

        return created;
      },
      'Error bulk-replacing text replacement rules',
    );
  }

  // ============================================================================
  // Internals
  // ============================================================================

  /** Tell every open window that the rules changed. */
  private announce(change: 'created' | 'updated' | 'deleted' | 'replaced'): void {
    logger.debug('Announcing a text replacement rule change', { change });
    publishRealtime('settings');
  }

  private async assertNoConflict(
    fromText: string,
    caseSensitive: boolean,
    excludeId: string | null,
  ): Promise<void> {
    // Strict: a failed read must not look like "no rule has this text" and
    // let a duplicate in.
    const all = await this.findByFilterOrThrow({} as TypedQueryFilter<TextReplacementRule>);
    logger.debug('Checked text replacement rules for a conflict', { fromText, caseSensitive, rules: all.length });
    const conflict = all.find((row) => {
      if (excludeId && row.id === excludeId) return false;
      if (row.caseSensitive !== caseSensitive) return false;
      if (caseSensitive) {
        return row.fromText === fromText;
      }
      return row.fromText.toLowerCase() === fromText.toLowerCase();
    });
    if (conflict) {
      throw new TextReplacementRuleConflictError(fromText, caseSensitive);
    }
  }
}
