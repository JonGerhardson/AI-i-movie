import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type Database from 'better-sqlite3';
import { openCatalogInMemory, closeCatalog } from './schema.js';
import {
  insertSource,
  insertScenes,
  insertTranscriptSegments,
  insertEmbedding,
  insertClassification,
  insertCorrection,
  getSource,
  getAllSources,
  getScenesForSource,
  getEmbedding,
  getAllEmbeddings,
  getTranscriptForScene,
  getCorrections,
} from './queries.js';
import type { SceneBoundary, TranscriptSegment } from '../../common/types.js';

describe('Catalog DB', () => {
  let db: Database.Database;

  before(() => {
    db = openCatalogInMemory();
  });

  after(() => {
    closeCatalog(db);
  });

  it('should insert and retrieve a source', () => {
    insertSource(db, {
      source_id: 'src_01',
      filename: 'clip_01.mp4',
      file_hash: 'abc123',
      duration: '00:01:30.000',
      resolution: '1920x1080',
      codec: 'h264',
      fps: 29.97,
      ingested_at: new Date().toISOString(),
    });

    const src = getSource(db, 'src_01');
    assert.ok(src);
    assert.equal(src.filename, 'clip_01.mp4');
    assert.equal(src.file_hash, 'abc123');
    assert.equal(src.has_speech, 0);

    const all = getAllSources(db);
    assert.equal(all.length, 1);
  });

  it('should insert and retrieve scenes', () => {
    const scenes: SceneBoundary[] = [
      { index: 0, start: '00:00:00.000', end: '00:00:10.000', duration_seconds: 10, midframe_timestamp: '00:00:05.000' },
      { index: 1, start: '00:00:10.000', end: '00:00:25.000', duration_seconds: 15, midframe_timestamp: '00:00:17.500' },
    ];
    insertScenes(db, 'src_01', scenes);

    const rows = getScenesForSource(db, 'src_01');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].scene_id, 'src_01_scene_00');
    assert.equal(rows[1].scene_id, 'src_01_scene_01');
    assert.equal(rows[0].duration_seconds, 10);
    assert.equal(rows[1].start_time, '00:00:10.000');
  });

  it('should insert and retrieve transcript segments', () => {
    const segments: TranscriptSegment[] = [
      { speaker: 'SPEAKER_01', start: '00:00:01.000', end: '00:00:03.000', text: 'Hello world', words: [] },
    ];
    insertTranscriptSegments(db, 'src_01_scene_00', segments);

    const rows = getTranscriptForScene(db, 'src_01_scene_00');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, 'Hello world');
    assert.equal(rows[0].speaker, 'SPEAKER_01');
  });

  it('should insert and retrieve embeddings with BLOB fidelity', () => {
    const original = new Float32Array([0.1, 0.2, 0.3, -0.5, 1.0]);
    insertEmbedding(db, 'src_01_scene_00', original);

    const row = getEmbedding(db, 'src_01_scene_00');
    assert.ok(row);
    const restored = new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength / 4);
    assert.equal(restored.length, original.length);
    for (let i = 0; i < original.length; i++) {
      assert.ok(Math.abs(restored[i] - original[i]) < 1e-6, `Mismatch at index ${i}`);
    }

    const allEmb = getAllEmbeddings(db);
    assert.equal(allEmb.length, 1);
  });

  it('should insert classifications (tags + auto_tags)', () => {
    insertClassification(db, 'src_01_scene_00', { trick_type: 'kickflip', location: 'park' }, ['outdoor', 'daytime'], 'A kickflip in the park');

    const scene = getScenesForSource(db, 'src_01')[0];
    assert.equal(scene.vlm_description, 'A kickflip in the park');
    assert.equal(scene.cataloged, 1);
  });

  it('should insert corrections and update tags', () => {
    insertCorrection(db, 'src_01_scene_00', 'trick_type', 'kickflip', 'heelflip');

    const corrections = getCorrections(db);
    assert.equal(corrections.length, 1);
    assert.equal(corrections[0].original_value, 'kickflip');
    assert.equal(corrections[0].corrected_value, 'heelflip');
  });

  it('should enforce FK constraints', () => {
    assert.throws(() => {
      insertScenes(db, 'nonexistent_source', [
        { index: 0, start: '00:00:00.000', end: '00:00:05.000', duration_seconds: 5, midframe_timestamp: '00:00:02.500' },
      ]);
    });
  });
});
