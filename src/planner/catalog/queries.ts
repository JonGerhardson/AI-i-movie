import type Database from 'better-sqlite3';
import type { SceneBoundary, TranscriptSegment } from '../../common/types.js';

// ─── Row Types ──────────────────────────────────────────────────

export interface SourceRow {
  source_id: string;
  filename: string;
  file_hash: string;
  duration: string | null;
  resolution: string | null;
  codec: string | null;
  fps: number | null;
  has_speech: number;
  ingested_at: string;
}

export interface SceneRow {
  scene_id: string;
  source_id: string;
  scene_index: number;
  start_time: string;
  end_time: string;
  duration_seconds: number;
  midframe_timestamp: string | null;
  grid_position: number | null;
  vlm_description: string | null;
  cataloged: number;
}

export interface SceneTranscriptRow {
  scene_id: string;
  speaker: string | null;
  start_time: string;
  end_time: string;
  text: string;
}

export interface EmbeddingRow {
  scene_id: string;
  embedding: Buffer;
}

export interface CorrectionRow {
  correction_id: number;
  scene_id: string;
  field_name: string;
  original_value: string;
  corrected_value: string;
  corrected_at: string;
}

// ─── Write Operations ───────────────────────────────────────────

export function insertSource(
  db: Database.Database,
  source: Omit<SourceRow, 'has_speech'> & { has_speech?: number },
): void {
  db.prepare(`
    INSERT INTO sources (source_id, filename, file_hash, duration, resolution, codec, fps, has_speech, ingested_at)
    VALUES (@source_id, @filename, @file_hash, @duration, @resolution, @codec, @fps, @has_speech, @ingested_at)
  `).run({ has_speech: 0, ...source });
}

export function insertScenes(
  db: Database.Database,
  sourceId: string,
  scenes: SceneBoundary[],
): void {
  const stmt = db.prepare(`
    INSERT INTO scenes (scene_id, source_id, scene_index, start_time, end_time, duration_seconds, midframe_timestamp, grid_position)
    VALUES (@scene_id, @source_id, @scene_index, @start_time, @end_time, @duration_seconds, @midframe_timestamp, @grid_position)
  `);
  const insertMany = db.transaction((rows: SceneBoundary[]) => {
    for (const s of rows) {
      stmt.run({
        scene_id: `${sourceId}_scene_${String(s.index).padStart(2, '0')}`,
        source_id: sourceId,
        scene_index: s.index,
        start_time: s.start,
        end_time: s.end,
        duration_seconds: s.duration_seconds,
        midframe_timestamp: s.midframe_timestamp,
        grid_position: s.index,
      });
    }
  });
  insertMany(scenes);
}

export function insertTranscriptSegments(
  db: Database.Database,
  sceneId: string,
  segments: TranscriptSegment[],
): void {
  const stmt = db.prepare(`
    INSERT INTO scene_transcripts (scene_id, speaker, start_time, end_time, text)
    VALUES (@scene_id, @speaker, @start_time, @end_time, @text)
  `);
  const insertMany = db.transaction((rows: TranscriptSegment[]) => {
    for (const seg of rows) {
      stmt.run({
        scene_id: sceneId,
        speaker: seg.speaker,
        start_time: seg.start,
        end_time: seg.end,
        text: seg.text,
      });
    }
  });
  insertMany(segments);
}

export function insertEmbedding(
  db: Database.Database,
  sceneId: string,
  embedding: Float32Array,
): void {
  db.prepare(`
    INSERT OR REPLACE INTO scene_embeddings (scene_id, embedding) VALUES (?, ?)
  `).run(sceneId, Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength));
}

export function insertClassification(
  db: Database.Database,
  sceneId: string,
  tags: Record<string, string>,
  autoTags: string[],
  description: string | null,
): void {
  const tagStmt = db.prepare(`
    INSERT OR REPLACE INTO scene_tags (scene_id, field_name, field_value, source) VALUES (?, ?, ?, 'vlm')
  `);
  const autoTagStmt = db.prepare(`
    INSERT OR IGNORE INTO scene_auto_tags (scene_id, tag) VALUES (?, ?)
  `);
  const updateScene = db.prepare(`
    UPDATE scenes SET vlm_description = ?, cataloged = 1 WHERE scene_id = ?
  `);

  db.transaction(() => {
    for (const [field, value] of Object.entries(tags)) {
      tagStmt.run(sceneId, field, value);
    }
    for (const tag of autoTags) {
      autoTagStmt.run(sceneId, tag);
    }
    if (description !== null) {
      updateScene.run(description, sceneId);
    }
  })();
}

export function insertCorrection(
  db: Database.Database,
  sceneId: string,
  fieldName: string,
  originalValue: string,
  correctedValue: string,
): void {
  db.prepare(`
    INSERT INTO corrections (scene_id, field_name, original_value, corrected_value, corrected_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(sceneId, fieldName, originalValue, correctedValue, new Date().toISOString());

  // Also update the tag
  db.prepare(`
    INSERT OR REPLACE INTO scene_tags (scene_id, field_name, field_value, source) VALUES (?, ?, ?, 'user_correction')
  `).run(sceneId, fieldName, correctedValue);
}

// ─── Read Operations ────────────────────────────────────────────

export function getSource(db: Database.Database, sourceId: string): SourceRow | undefined {
  return db.prepare('SELECT * FROM sources WHERE source_id = ?').get(sourceId) as SourceRow | undefined;
}

export function getAllSources(db: Database.Database): SourceRow[] {
  return db.prepare('SELECT * FROM sources ORDER BY source_id').all() as SourceRow[];
}

export function getScenesForSource(db: Database.Database, sourceId: string): SceneRow[] {
  return db.prepare('SELECT * FROM scenes WHERE source_id = ? ORDER BY scene_index').all(sourceId) as SceneRow[];
}

export function getEmbedding(db: Database.Database, sceneId: string): EmbeddingRow | undefined {
  return db.prepare('SELECT * FROM scene_embeddings WHERE scene_id = ?').get(sceneId) as EmbeddingRow | undefined;
}

export function getAllEmbeddings(db: Database.Database): EmbeddingRow[] {
  return db.prepare('SELECT * FROM scene_embeddings').all() as EmbeddingRow[];
}

export function getTranscriptForScene(db: Database.Database, sceneId: string): SceneTranscriptRow[] {
  return db.prepare('SELECT * FROM scene_transcripts WHERE scene_id = ? ORDER BY start_time').all(sceneId) as SceneTranscriptRow[];
}

export function getCorrections(db: Database.Database): CorrectionRow[] {
  return db.prepare('SELECT * FROM corrections ORDER BY corrected_at DESC').all() as CorrectionRow[];
}

// ─── Phase 4 Operations ──────────────────────────────────────────

export interface RelationshipRow {
  scene_id_a: string;
  scene_id_b: string;
  relationship: string;
  similarity_score: number | null;
  source: string;
}

export interface TagSummaryRow {
  field_name: string;
  field_value: string;
  count: number;
}

export function insertRelationship(
  db: Database.Database,
  sceneIdA: string,
  sceneIdB: string,
  relationship: string,
  similarityScore: number,
): void {
  db.prepare(`
    INSERT OR REPLACE INTO scene_relationships (scene_id_a, scene_id_b, relationship, similarity_score, source)
    VALUES (?, ?, ?, ?, 'embedding')
  `).run(sceneIdA, sceneIdB, relationship, similarityScore);
}

export function getRelationships(db: Database.Database): RelationshipRow[] {
  return db.prepare('SELECT * FROM scene_relationships ORDER BY similarity_score DESC').all() as RelationshipRow[];
}

export function getUncatalogedSources(db: Database.Database): string[] {
  const rows = db.prepare(`
    SELECT DISTINCT source_id FROM scenes WHERE cataloged = 0 ORDER BY source_id
  `).all() as Array<{ source_id: string }>;
  return rows.map((r) => r.source_id);
}

export function getSceneTagSummary(db: Database.Database): TagSummaryRow[] {
  return db.prepare(`
    SELECT field_name, field_value, COUNT(*) as count
    FROM scene_tags
    GROUP BY field_name, field_value
    ORDER BY field_name, count DESC
  `).all() as TagSummaryRow[];
}

// ─── Phase 6 Operations ──────────────────────────────────────────

export interface ProjectStats {
  source_count: number;
  scene_count: number;
  cataloged_count: number;
}

export function getProjectStats(db: Database.Database): ProjectStats {
  const sources = db.prepare('SELECT COUNT(*) as c FROM sources').get() as { c: number };
  const scenes = db.prepare('SELECT COUNT(*) as c FROM scenes').get() as { c: number };
  const cataloged = db.prepare('SELECT COUNT(*) as c FROM scenes WHERE cataloged = 1').get() as { c: number };
  return {
    source_count: sources.c,
    scene_count: scenes.c,
    cataloged_count: cataloged.c,
  };
}

export function getSourceByFilename(db: Database.Database, filename: string): SourceRow | undefined {
  return db.prepare('SELECT * FROM sources WHERE filename = ?').get(filename) as SourceRow | undefined;
}
