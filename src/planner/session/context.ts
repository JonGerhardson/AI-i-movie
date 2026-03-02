import type Database from 'better-sqlite3';
import type { SessionContext, CatalogQuery, CatalogSlice, CatalogSummary, ProjectStatus } from '../../common/types.js';
import type { SceneRow, TagSummaryRow } from '../catalog/queries.js';
import { getProjectStats, getSceneTagSummary, getAllSources } from '../catalog/queries.js';
import { type ProjectHandle } from '../project.js';
import { readProjectBrief } from '../project.js';
import { getProjectStatus } from './recovery.js';

export async function buildSessionContext(handle: ProjectHandle): Promise<SessionContext> {
  let brief = null;
  try {
    brief = await readProjectBrief(handle.path);
  } catch {
    // no brief yet
  }

  let edl = null;
  try {
    const { readEDL } = await import('../edl/edl.js');
    edl = await readEDL(handle.path);
  } catch {
    // no EDL yet
  }

  const stats = getProjectStatus(handle);

  return { brief, edl, stats };
}

export function queryCatalogSlice(
  db: Database.Database,
  query: CatalogQuery,
): CatalogSlice {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.tags) {
    for (const [field, value] of Object.entries(query.tags)) {
      conditions.push(`s.scene_id IN (SELECT scene_id FROM scene_tags WHERE field_name = ? AND field_value = ?)`);
      params.push(field, value);
    }
  }

  if (query.transcript_search) {
    conditions.push(`s.scene_id IN (SELECT scene_id FROM scene_transcripts WHERE text LIKE ?)`);
    params.push(`%${query.transcript_search}%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = query.limit ?? 50;

  const countRow = db.prepare(
    `SELECT COUNT(*) as c FROM scenes s ${where}`,
  ).get(...params) as { c: number };

  const scenes = db.prepare(
    `SELECT * FROM scenes s ${where} ORDER BY s.source_id, s.scene_index LIMIT ?`,
  ).all(...params, limit) as SceneRow[];

  return { scenes, total_matching: countRow.c };
}

export function summarizeCatalog(db: Database.Database): CatalogSummary {
  const stats = getProjectStats(db);
  const tagDist = getSceneTagSummary(db);
  const pct = stats.scene_count > 0
    ? Math.round((stats.cataloged_count / stats.scene_count) * 100)
    : 0;

  return {
    source_count: stats.source_count,
    scene_count: stats.scene_count,
    cataloged_pct: pct,
    tag_distribution: tagDist,
  };
}
