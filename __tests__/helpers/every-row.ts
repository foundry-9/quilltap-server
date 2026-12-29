/**
 * What a `readEvery…` of a repository answers when every row is sound, for a
 * stub that has the rows.
 */

import type { EveryRow } from '@/lib/database/repositories/every-row'

export const everyRow = <T>(rows: readonly T[] = []): EveryRow<T> => ({ rows: [...rows], skipped: [] })
