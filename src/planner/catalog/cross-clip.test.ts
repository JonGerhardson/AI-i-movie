import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type Database from 'better-sqlite3';
import { openCatalogInMemory, closeCatalog } from './schema.js';
import { insertSource, insertScenes, insertEmbedding, getRelationships } from './queries.js';
import { cosineSimilarity, computeRelationships } from './cross-clip.js';
import type { SceneBoundary } from '../../common/types.js';

describe('Cross-Clip Analysis', () => {
  describe('cosineSimilarity', () => {
    it('should return 1.0 for identical vectors', () => {
      const v = new Float32Array([1, 2, 3]);
      assert.ok(Math.abs(cosineSimilarity(v, v) - 1.0) < 1e-6);
    });

    it('should return 0 for orthogonal vectors', () => {
      const a = new Float32Array([1, 0, 0]);
      const b = new Float32Array([0, 1, 0]);
      assert.ok(Math.abs(cosineSimilarity(a, b)) < 1e-6);
    });

    it('should return -1 for opposite vectors', () => {
      const a = new Float32Array([1, 0]);
      const b = new Float32Array([-1, 0]);
      assert.ok(Math.abs(cosineSimilarity(a, b) + 1.0) < 1e-6);
    });

    it('should throw for mismatched lengths', () => {
      const a = new Float32Array([1, 2]);
      const b = new Float32Array([1, 2, 3]);
      assert.throws(() => cosineSimilarity(a, b));
    });

    it('should return 0 for zero vectors', () => {
      const a = new Float32Array([0, 0, 0]);
      const b = new Float32Array([1, 2, 3]);
      assert.equal(cosineSimilarity(a, b), 0);
    });
  });

  describe('computeRelationships', () => {
    let db: Database.Database;

    before(() => {
      db = openCatalogInMemory();

      // Source A: two adjacent scenes with similar embeddings
      insertSource(db, {
        source_id: 'srcA',
        filename: 'a.mp4',
        file_hash: 'hA',
        duration: '00:00:20.000',
        resolution: '1920x1080',
        codec: 'h264',
        fps: 30,
        ingested_at: new Date().toISOString(),
      });
      const scenesA: SceneBoundary[] = [
        { index: 0, start: '00:00:00.000', end: '00:00:10.000', duration_seconds: 10, midframe_timestamp: '00:00:05.000' },
        { index: 1, start: '00:00:10.000', end: '00:00:20.000', duration_seconds: 10, midframe_timestamp: '00:00:15.000' },
        { index: 2, start: '00:00:20.000', end: '00:00:30.000', duration_seconds: 10, midframe_timestamp: '00:00:25.000' },
      ];
      insertScenes(db, 'srcA', scenesA);

      // Source B: one scene with close timestamp to srcA scene 0
      insertSource(db, {
        source_id: 'srcB',
        filename: 'b.mp4',
        file_hash: 'hB',
        duration: '00:00:10.000',
        resolution: '1920x1080',
        codec: 'h264',
        fps: 30,
        ingested_at: new Date().toISOString(),
      });
      const scenesB: SceneBoundary[] = [
        { index: 0, start: '00:00:00.000', end: '00:00:10.000', duration_seconds: 10, midframe_timestamp: '00:00:05.000' },
      ];
      insertScenes(db, 'srcB', scenesB);

      // Nearly identical embedding for srcA_scene_00 and srcA_scene_01 (same_shot_continuation)
      const base = new Float32Array([0.5, 0.3, 0.8, 0.1]);
      const similar = new Float32Array([0.51, 0.29, 0.81, 0.09]);
      const different = new Float32Array([-0.5, 0.9, -0.1, 0.3]);

      insertEmbedding(db, 'srcA_scene_00', base);
      insertEmbedding(db, 'srcA_scene_01', similar);
      insertEmbedding(db, 'srcA_scene_02', different);
      // srcB scene very similar to srcA scene 0 → multi_angle (timestamps < 30s)
      insertEmbedding(db, 'srcB_scene_00', base);
    });

    after(() => closeCatalog(db));

    it('should detect same_shot_continuation for adjacent same-source scenes', () => {
      const count = computeRelationships(db);
      assert.ok(count > 0);
      const rels = getRelationships(db);
      const cont = rels.find(
        (r) => r.relationship === 'same_shot_continuation',
      );
      assert.ok(cont, 'Should find same_shot_continuation');
      assert.ok(cont.similarity_score! > 0.85);
    });

    it('should detect multi_angle for cross-source scenes with close timestamps', () => {
      const rels = getRelationships(db);
      const ma = rels.find((r) => r.relationship === 'multi_angle');
      assert.ok(ma, 'Should find multi_angle relationship');
    });

    it('should not create relationships for dissimilar scenes', () => {
      const rels = getRelationships(db);
      const withDifferent = rels.filter(
        (r) => r.scene_id_a === 'srcA_scene_02' || r.scene_id_b === 'srcA_scene_02',
      );
      assert.equal(withDifferent.length, 0);
    });
  });
});
