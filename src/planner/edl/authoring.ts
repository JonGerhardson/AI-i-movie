import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { EDL, EDLCut, Intent } from '../../common/types.js';
import { timestampToSeconds } from '../../common/time.js';
import { bumpVersion } from './edl.js';
import {
  getSceneWithSource,
  getTagsForScene,
  searchTranscripts,
  type SceneWithSourceRow,
  type SceneTagRow,
} from './queries.js';

// ─── Catalog Query Helpers ──────────────────────────────────────

export interface SceneSearchResult {
  scene_id: string;
  source_id: string;
  filename: string;
  start_time: string;
  end_time: string;
  duration_seconds: number;
  tags: Record<string, string>;
  transcript_excerpt: string | null;
}

export function findScenesByTags(
  db: Database.Database,
  filters: Record<string, string>,
): SceneSearchResult[] {
  const entries = Object.entries(filters);
  if (entries.length === 0) return [];

  // Build query: scenes that match ALL tag filters
  const conditions = entries.map(
    (_, i) => `EXISTS (SELECT 1 FROM scene_tags WHERE scene_tags.scene_id = s.scene_id AND field_name = ? AND field_value = ?)`,
  ).join(' AND ');

  const params = entries.flatMap(([k, v]) => [k, v]);

  const rows = db.prepare(`
    SELECT s.scene_id, s.source_id, src.filename, s.start_time, s.end_time, s.duration_seconds
    FROM scenes s
    JOIN sources src ON src.source_id = s.source_id
    WHERE ${conditions}
    ORDER BY src.filename, s.scene_index
  `).all(...params) as Array<{
    scene_id: string; source_id: string; filename: string;
    start_time: string; end_time: string; duration_seconds: number;
  }>;

  return rows.map((r) => ({
    ...r,
    tags: Object.fromEntries(
      getTagsForScene(db, r.scene_id).map((t) => [t.field_name, t.field_value]),
    ),
    transcript_excerpt: getFirstTranscript(db, r.scene_id),
  }));
}

export function findScenesByTranscript(
  db: Database.Database,
  keywords: string[],
): SceneSearchResult[] {
  const rows = searchTranscripts(db, keywords);
  const seen = new Set<string>();
  const results: SceneSearchResult[] = [];

  for (const row of rows) {
    if (seen.has(row.scene_id)) continue;
    seen.add(row.scene_id);

    const scene = getSceneWithSource(db, row.scene_id);
    if (!scene) continue;

    results.push({
      scene_id: scene.scene_id,
      source_id: scene.source_id,
      filename: scene.filename,
      start_time: scene.start_time,
      end_time: scene.end_time,
      duration_seconds: scene.duration_seconds,
      tags: Object.fromEntries(
        getTagsForScene(db, scene.scene_id).map((t) => [t.field_name, t.field_value]),
      ),
      transcript_excerpt: row.text,
    });
  }
  return results;
}

export function findScenesByDuration(
  db: Database.Database,
  minSec: number,
  maxSec: number,
): SceneSearchResult[] {
  const rows = db.prepare(`
    SELECT s.scene_id, s.source_id, src.filename, s.start_time, s.end_time, s.duration_seconds
    FROM scenes s
    JOIN sources src ON src.source_id = s.source_id
    WHERE s.duration_seconds >= ? AND s.duration_seconds <= ?
    ORDER BY src.filename, s.scene_index
  `).all(minSec, maxSec) as Array<{
    scene_id: string; source_id: string; filename: string;
    start_time: string; end_time: string; duration_seconds: number;
  }>;

  return rows.map((r) => ({
    ...r,
    tags: Object.fromEntries(
      getTagsForScene(db, r.scene_id).map((t) => [t.field_name, t.field_value]),
    ),
    transcript_excerpt: getFirstTranscript(db, r.scene_id),
  }));
}

function getFirstTranscript(db: Database.Database, sceneId: string): string | null {
  const row = db.prepare(
    'SELECT text FROM scene_transcripts WHERE scene_id = ? ORDER BY start_time LIMIT 1',
  ).get(sceneId) as { text: string } | undefined;
  return row?.text ?? null;
}

// ─── EDL Mutations ──────────────────────────────────────────────

export function appendCut(edl: EDL, cut: EDLCut): EDL {
  return bumpVersion({ ...edl, sequence: [...edl.sequence, cut] });
}

export function insertCut(edl: EDL, index: number, cut: EDLCut): EDL {
  const sequence = [...edl.sequence];
  sequence.splice(index, 0, cut);
  return bumpVersion({ ...edl, sequence });
}

export function removeCut(edl: EDL, cutId: string): EDL {
  return bumpVersion({
    ...edl,
    sequence: edl.sequence.filter((c) => c.id !== cutId),
  });
}

export function reorderCuts(edl: EDL, cutIds: string[]): EDL {
  if (cutIds.length !== edl.sequence.length) {
    throw new Error('reorderCuts must include all existing cut IDs');
  }

  const cutMap = new Map(edl.sequence.map((c) => [c.id, c]));
  const sequence = cutIds.map((id) => {
    const cut = cutMap.get(id);
    if (!cut) throw new Error(`Cut not found: ${id}`);
    return cut;
  });
  return bumpVersion({ ...edl, sequence });
}

export function trimCut(edl: EDL, cutId: string, newStart: string, newEnd: string): EDL {
  return bumpVersion({
    ...edl,
    sequence: edl.sequence.map((c) =>
      c.id === cutId ? { ...c, start: newStart, end: newEnd } : c,
    ),
  });
}

export function setTransition(
  edl: EDL,
  cutId: string,
  side: 'in' | 'out',
  transition: { type: string; duration: number } | null,
): EDL {
  const key = side === 'in' ? 'transition_in' : 'transition_out';
  return bumpVersion({
    ...edl,
    sequence: edl.sequence.map((c) =>
      c.id === cutId ? { ...c, [key]: transition } : c,
    ),
  });
}

export function setCutIntent(edl: EDL, cutId: string, intent: Intent): EDL {
  return bumpVersion({
    ...edl,
    sequence: edl.sequence.map((c) =>
      c.id === cutId ? { ...c, intent } : c,
    ),
  });
}

export function buildCutFromScene(
  db: Database.Database,
  sceneId: string,
  label?: string,
  intent?: Intent,
): EDLCut {
  const scene = getSceneWithSource(db, sceneId);
  if (!scene) throw new Error(`Scene not found: ${sceneId}`);

  const tags = getTagsForScene(db, sceneId);
  const transcript = getFirstTranscript(db, sceneId);

  return {
    id: randomUUID().slice(0, 8),
    source_id: scene.source_id,
    scene_id: sceneId,
    start: scene.start_time,
    end: scene.end_time,
    label: label ?? `Scene ${scene.scene_index}`,
    taxonomy_snapshot: Object.fromEntries(tags.map((t) => [t.field_name, t.field_value])),
    transcript_excerpt: transcript,
    intent: intent ?? { intent_class: 'INTENT_STYLISTIC' },
    effects: [],
    transition_in: null,
    transition_out: null,
  };
}

export function computeTotalDuration(edl: EDL): number {
  let total = 0;
  for (const cut of edl.sequence) {
    total += parseTimeDiff(cut.end, cut.start);
    // Subtract transition overlap with previous cut
    if (cut.transition_in) {
      total -= cut.transition_in.duration;
    }
  }
  return Math.max(0, total);
}

function parseTimeDiff(end: string, start: string): number {
  return timestampToSeconds(end) - timestampToSeconds(start);
}
