import type Database from 'better-sqlite3';

export interface SceneWithSourceRow {
  scene_id: string;
  source_id: string;
  scene_index: number;
  start_time: string;
  end_time: string;
  duration_seconds: number;
  midframe_timestamp: string | null;
  vlm_description: string | null;
  filename: string;
}

export interface SceneTagRow {
  scene_id: string;
  field_name: string;
  field_value: string;
}

export interface TranscriptSearchRow {
  scene_id: string;
  speaker: string | null;
  start_time: string;
  end_time: string;
  text: string;
}

export function getSceneWithSource(
  db: Database.Database,
  sceneId: string,
): SceneWithSourceRow | undefined {
  return db.prepare(`
    SELECT s.scene_id, s.source_id, s.scene_index, s.start_time, s.end_time,
           s.duration_seconds, s.midframe_timestamp, s.vlm_description, src.filename
    FROM scenes s
    JOIN sources src ON src.source_id = s.source_id
    WHERE s.scene_id = ?
  `).get(sceneId) as SceneWithSourceRow | undefined;
}

export function getTagsForScene(
  db: Database.Database,
  sceneId: string,
): SceneTagRow[] {
  return db.prepare(
    'SELECT scene_id, field_name, field_value FROM scene_tags WHERE scene_id = ?',
  ).all(sceneId) as SceneTagRow[];
}

export function searchTranscripts(
  db: Database.Database,
  keywords: string[],
): TranscriptSearchRow[] {
  if (keywords.length === 0) return [];

  const conditions = keywords.map(() => 'text LIKE ?').join(' OR ');
  const params = keywords.map((k) => `%${k}%`);

  return db.prepare(`
    SELECT scene_id, speaker, start_time, end_time, text
    FROM scene_transcripts
    WHERE ${conditions}
    ORDER BY scene_id, start_time
  `).all(...params) as TranscriptSearchRow[];
}

export function getSourceFilePath(
  db: Database.Database,
  sourceId: string,
): string | undefined {
  const row = db.prepare(
    'SELECT filename FROM sources WHERE source_id = ?',
  ).get(sourceId) as { filename: string } | undefined;
  return row?.filename;
}
