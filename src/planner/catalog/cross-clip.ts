import type Database from 'better-sqlite3';
import { getAllEmbeddings, getScenesForSource, insertRelationship } from './queries.js';
import type { SceneRow } from './queries.js';

/**
 * Cosine similarity between two Float32Arrays.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error('Vectors must have same length');
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

interface SceneInfo {
  scene_id: string;
  source_id: string;
  scene_index: number;
  start_seconds: number;
  embedding: Float32Array;
}

function parseTimeToSeconds(time: string): number {
  const parts = time.split(':');
  const h = parseFloat(parts[0]);
  const m = parseFloat(parts[1]);
  const s = parseFloat(parts[2]);
  return h * 3600 + m * 60 + s;
}

/**
 * Compute pairwise cross-clip relationships from CLIP embeddings.
 * Writes results to scene_relationships table.
 */
export function computeRelationships(db: Database.Database): number {
  const embRows = getAllEmbeddings(db);
  if (embRows.length < 2) return 0;

  // Build scene info map
  const sceneCache = new Map<string, SceneRow>();
  const infos: SceneInfo[] = [];

  for (const row of embRows) {
    const emb = new Float32Array(
      row.embedding.buffer,
      row.embedding.byteOffset,
      row.embedding.byteLength / 4,
    );

    // Get scene info if not cached
    if (!sceneCache.has(row.scene_id)) {
      // Extract source_id from scene_id pattern: {source_id}_scene_{nn}
      const match = row.scene_id.match(/^(.+)_scene_\d+$/);
      if (match) {
        const sourceId = match[1];
        const scenes = getScenesForSource(db, sourceId);
        for (const s of scenes) sceneCache.set(s.scene_id, s);
      }
    }

    const scene = sceneCache.get(row.scene_id);
    if (!scene) continue;

    infos.push({
      scene_id: row.scene_id,
      source_id: scene.source_id,
      scene_index: scene.scene_index,
      start_seconds: parseTimeToSeconds(scene.start_time),
      embedding: emb,
    });
  }

  let count = 0;

  // Pairwise comparisons
  for (let i = 0; i < infos.length; i++) {
    for (let j = i + 1; j < infos.length; j++) {
      const a = infos[i];
      const b = infos[j];
      const sim = cosineSimilarity(a.embedding, b.embedding);

      if (sim <= 0.85) continue;

      const sameSource = a.source_id === b.source_id;
      const adjacent = sameSource && Math.abs(a.scene_index - b.scene_index) === 1;
      const timeDelta = Math.abs(a.start_seconds - b.start_seconds);

      let relationship: string;
      if (sameSource && adjacent) {
        relationship = 'same_shot_continuation';
      } else if (sameSource) {
        relationship = 'same_setup_revisited';
      } else if (timeDelta < 30) {
        relationship = 'multi_angle';
      } else {
        relationship = 'same_spot';
      }

      insertRelationship(db, a.scene_id, b.scene_id, relationship, sim);
      count++;
    }
  }

  return count;
}
