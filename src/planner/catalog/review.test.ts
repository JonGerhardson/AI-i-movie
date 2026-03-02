import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type Database from 'better-sqlite3';
import { openCatalogInMemory, closeCatalog } from './schema.js';
import { insertSource, insertScenes, insertClassification, getCorrections } from './queries.js';
import { buildCatalogSummary, collectProposedValues, presentReview, applyCorrection } from './review.js';
import type { SceneBoundary, SceneClassification } from '../../common/types.js';

describe('Catalog Review', () => {
  let db: Database.Database;

  before(() => {
    db = openCatalogInMemory();
    insertSource(db, {
      source_id: 'src_01',
      filename: 'clip.mp4',
      file_hash: 'h1',
      duration: '00:00:30.000',
      resolution: '1920x1080',
      codec: 'h264',
      fps: 30,
      ingested_at: new Date().toISOString(),
    });
    const scenes: SceneBoundary[] = [
      { index: 0, start: '00:00:00.000', end: '00:00:15.000', duration_seconds: 15, midframe_timestamp: '00:00:07.500' },
      { index: 1, start: '00:00:15.000', end: '00:00:30.000', duration_seconds: 15, midframe_timestamp: '00:00:22.500' },
    ];
    insertScenes(db, 'src_01', scenes);
    // Classify first scene only
    insertClassification(db, 'src_01_scene_00', { shot_type: 'wide', mood: 'calm' }, ['outdoor'], 'Wide calm shot');
  });

  after(() => closeCatalog(db));

  it('should build catalog summary with tag counts', () => {
    const summary = buildCatalogSummary(db);
    assert.equal(summary.total_sources, 1);
    assert.equal(summary.uncataloged_sources, 1); // src_01 still has uncataloged scene_01
    assert.equal(summary.tag_counts['shot_type']['wide'], 1);
    assert.equal(summary.tag_counts['mood']['calm'], 1);
  });

  it('should present review as formatted text', () => {
    const summary = buildCatalogSummary(db);
    const text = presentReview(summary);
    assert.ok(text.includes('Catalog Review'));
    assert.ok(text.includes('1 total'));
    assert.ok(text.includes('1 uncataloged'));
    assert.ok(text.includes('[shot_type]'));
    assert.ok(text.includes('wide: 1'));
  });

  it('should collect proposed values with counts', () => {
    const classifications: SceneClassification[] = [
      {
        scene_index: 0,
        taxonomy_tags: {},
        auto_tags: [],
        description: '',
        proposed_new_values: [
          { field: 'mood', value: 'tense', reason: 'feels tense' },
          { field: 'shot_type', value: 'drone', reason: 'aerial' },
        ],
      },
      {
        scene_index: 1,
        taxonomy_tags: {},
        auto_tags: [],
        description: '',
        proposed_new_values: [
          { field: 'mood', value: 'tense', reason: 'very tense' },
        ],
      },
    ];
    const proposed = collectProposedValues(classifications);
    assert.equal(proposed.length, 2);
    // Sorted by count descending
    assert.equal(proposed[0].field, 'mood');
    assert.equal(proposed[0].value, 'tense');
    assert.equal(proposed[0].count, 2);
    assert.equal(proposed[1].count, 1);
  });

  it('should apply correction and persist to DB', () => {
    applyCorrection(db, 'src_01_scene_00', 'shot_type', 'medium', 'wide');
    const corrections = getCorrections(db);
    assert.ok(corrections.length >= 1);
    const c = corrections.find((x) => x.scene_id === 'src_01_scene_00' && x.field_name === 'shot_type');
    assert.ok(c);
    assert.equal(c.corrected_value, 'medium');
  });
});
