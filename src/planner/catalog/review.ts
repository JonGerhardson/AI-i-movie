import type Database from 'better-sqlite3';
import {
  getSceneTagSummary,
  getUncatalogedSources,
  getAllSources,
  insertCorrection,
} from './queries.js';
import type { SceneClassification } from '../../common/types.js';

export interface CatalogSummary {
  total_sources: number;
  uncataloged_sources: number;
  tag_counts: Record<string, Record<string, number>>;
}

/**
 * Build a summary of catalog state: tag distributions, uncataloged count.
 */
export function buildCatalogSummary(db: Database.Database): CatalogSummary {
  const allSources = getAllSources(db);
  const uncataloged = getUncatalogedSources(db);
  const tagRows = getSceneTagSummary(db);

  const tag_counts: Record<string, Record<string, number>> = {};
  for (const row of tagRows) {
    if (!tag_counts[row.field_name]) tag_counts[row.field_name] = {};
    tag_counts[row.field_name][row.field_value] = row.count;
  }

  return {
    total_sources: allSources.length,
    uncataloged_sources: uncataloged.length,
    tag_counts,
  };
}

/**
 * Collect proposed_new_values from classification results (in-memory aggregation).
 */
export function collectProposedValues(
  classifications: SceneClassification[],
): Array<{ field: string; value: string; reason: string; count: number }> {
  const map = new Map<string, { field: string; value: string; reason: string; count: number }>();
  for (const cls of classifications) {
    for (const p of cls.proposed_new_values) {
      const key = `${p.field}:${p.value}`;
      const existing = map.get(key);
      if (existing) {
        existing.count++;
      } else {
        map.set(key, { field: p.field, value: p.value, reason: p.reason, count: 1 });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

/**
 * Format catalog summary for terminal display.
 */
export function presentReview(summary: CatalogSummary): string {
  const lines: string[] = [];
  lines.push('=== Catalog Review ===');
  lines.push(`Sources: ${summary.total_sources} total, ${summary.uncataloged_sources} uncataloged`);
  lines.push('');

  for (const [field, values] of Object.entries(summary.tag_counts)) {
    lines.push(`[${field}]`);
    for (const [value, count] of Object.entries(values)) {
      lines.push(`  ${value}: ${count}`);
    }
  }

  return lines.join('\n');
}

/**
 * Apply a user correction to a scene's classification.
 */
export function applyCorrection(
  db: Database.Database,
  sceneId: string,
  fieldName: string,
  correctedValue: string,
  originalValue: string = '',
): void {
  insertCorrection(db, sceneId, fieldName, originalValue, correctedValue);
}
