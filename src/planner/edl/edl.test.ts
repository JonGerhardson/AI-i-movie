import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { EDL, EDLCut, ProjectBrief, Intent } from '../../common/types.js';
import { openCatalogInMemory, closeCatalog } from '../catalog/schema.js';
import {
  insertSource,
  insertScenes,
  insertTranscriptSegments,
  insertClassification,
} from '../catalog/queries.js';
import { createEmptyEDL, readEDL, writeEDL, bumpVersion } from './edl.js';
import {
  appendCut,
  insertCut,
  removeCut,
  reorderCuts,
  trimCut,
  setTransition,
  setCutIntent,
  buildCutFromScene,
  computeTotalDuration,
  findScenesByTags,
  findScenesByTranscript,
  findScenesByDuration,
} from './authoring.js';
import {
  generateWorkOrders,
  selectRenderingStrategy,
} from './delegation.js';
import { generateSRT } from './assembly.js';

// ─── Helpers ────────────────────────────────────────────────────

function makeBrief(): ProjectBrief {
  return {
    project_type: 'highlight_reel',
    target_duration: '00:02:00',
    output_platform: 'youtube',
    creative_brief: 'A test project',
    taxonomy: { fields: [] },
    audio_direction: 'music_bed',
    caption_requirements: 'burned_in',
  };
}

function makeCut(id: string, start: string, end: string): EDLCut {
  return {
    id,
    source_id: 'src1',
    scene_id: 'src1_scene_00',
    start,
    end,
    label: `Cut ${id}`,
    taxonomy_snapshot: {},
    transcript_excerpt: null,
    intent: { intent_class: 'INTENT_STYLISTIC' },
    effects: [],
    transition_in: null,
    transition_out: null,
  };
}

function seedDB(db: Database.Database): void {
  insertSource(db, {
    source_id: 'src1',
    filename: '/media/clip1.mp4',
    file_hash: 'abc123',
    duration: '00:01:00.000',
    resolution: '1920x1080',
    codec: 'h264',
    fps: 30,
    ingested_at: new Date().toISOString(),
  });
  insertScenes(db, 'src1', [
    { index: 0, start: '00:00:00.000', end: '00:00:10.000', duration_seconds: 10, midframe_timestamp: '00:00:05.000' },
    { index: 1, start: '00:00:10.000', end: '00:00:25.000', duration_seconds: 15, midframe_timestamp: '00:00:17.500' },
    { index: 2, start: '00:00:25.000', end: '00:00:40.000', duration_seconds: 15, midframe_timestamp: '00:00:32.500' },
  ]);
  insertClassification(db, 'src1_scene_00', { mood: 'happy', setting: 'outdoor' }, ['sunny'], 'A sunny outdoor scene');
  insertClassification(db, 'src1_scene_01', { mood: 'tense', setting: 'indoor' }, ['dark'], 'An indoor tense scene');
  insertClassification(db, 'src1_scene_02', { mood: 'happy', setting: 'indoor' }, [], 'Happy indoor scene');
  insertTranscriptSegments(db, 'src1_scene_00', [
    { speaker: 'Alice', start: '00:00:01.000', end: '00:00:04.000', text: 'Hello world', words: [] },
  ]);
  insertTranscriptSegments(db, 'src1_scene_01', [
    { speaker: 'Bob', start: '00:00:12.000', end: '00:00:15.000', text: 'Something important', words: [] },
    { speaker: 'Bob', start: '00:00:16.000', end: '00:00:20.000', text: 'Very critical indeed', words: [] },
  ]);
}

// ─── Tests ──────────────────────────────────────────────────────

describe('EDL Schema I/O', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'edl-test-'));
  });

  after(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('createEmptyEDL scaffolds from brief', () => {
    const edl = createEmptyEDL(makeBrief());
    assert.equal(edl.version, 1);
    assert.equal(edl.project.output_platform, 'youtube');
    assert.equal(edl.sequence.length, 0);
    assert.equal(edl.audio.mix_strategy, 'music_bed');
    assert.equal(edl.captions.generate, true);
  });

  it('writeEDL + readEDL roundtrip', async () => {
    const edl = createEmptyEDL(makeBrief());
    await writeEDL(tmpDir, edl);
    const loaded = await readEDL(tmpDir);
    assert.deepEqual(loaded.project, edl.project);
    assert.equal(loaded.version, 1);
  });

  it('bumpVersion increments version and timestamp', async () => {
    const edl = createEmptyEDL(makeBrief());
    // Force a different timestamp by manually backdating the original
    const original = { ...edl, last_modified: '2020-01-01T00:00:00.000Z' };
    const bumped = bumpVersion(original);
    assert.equal(bumped.version, 2);
    assert.notEqual(bumped.last_modified, '2020-01-01T00:00:00.000Z');
  });
});

describe('EDL Authoring Mutations', () => {
  it('appendCut adds to end', () => {
    let edl = createEmptyEDL(makeBrief());
    const cut = makeCut('a', '00:00:00.000', '00:00:05.000');
    edl = appendCut(edl, cut);
    assert.equal(edl.sequence.length, 1);
    assert.equal(edl.sequence[0].id, 'a');
    assert.equal(edl.version, 2);
  });

  it('insertCut at index', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    edl = appendCut(edl, makeCut('c', '00:00:10.000', '00:00:15.000'));
    edl = insertCut(edl, 1, makeCut('b', '00:00:05.000', '00:00:10.000'));
    assert.equal(edl.sequence.length, 3);
    assert.deepEqual(edl.sequence.map((c) => c.id), ['a', 'b', 'c']);
  });

  it('removeCut removes by id', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    edl = appendCut(edl, makeCut('b', '00:00:05.000', '00:00:10.000'));
    edl = removeCut(edl, 'a');
    assert.equal(edl.sequence.length, 1);
    assert.equal(edl.sequence[0].id, 'b');
  });

  it('reorderCuts reorders by id list', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    edl = appendCut(edl, makeCut('b', '00:00:05.000', '00:00:10.000'));
    edl = appendCut(edl, makeCut('c', '00:00:10.000', '00:00:15.000'));
    edl = reorderCuts(edl, ['c', 'a', 'b']);
    assert.deepEqual(edl.sequence.map((c) => c.id), ['c', 'a', 'b']);
  });

  it('reorderCuts throws for unknown id', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    assert.throws(() => reorderCuts(edl, ['z']), /Cut not found: z/);
  });

  it('trimCut updates start/end', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:10.000'));
    edl = trimCut(edl, 'a', '00:00:02.000', '00:00:08.000');
    assert.equal(edl.sequence[0].start, '00:00:02.000');
    assert.equal(edl.sequence[0].end, '00:00:08.000');
  });

  it('setTransition sets transition_in/out', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    edl = setTransition(edl, 'a', 'out', { type: 'fade', duration: 0.5 });
    assert.deepEqual(edl.sequence[0].transition_out, { type: 'fade', duration: 0.5 });
    assert.equal(edl.sequence[0].transition_in, null);

    edl = setTransition(edl, 'a', 'in', { type: 'wipe', duration: 1 });
    assert.deepEqual(edl.sequence[0].transition_in, { type: 'wipe', duration: 1 });
  });

  it('setCutIntent updates intent', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    const intent: Intent = { intent_class: 'INTENT_CENTER', rationale: 'test' };
    edl = setCutIntent(edl, 'a', intent);
    assert.equal(edl.sequence[0].intent.intent_class, 'INTENT_CENTER');
  });

  it('computeTotalDuration sums durations minus transition overlaps', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:10.000'));
    const cutB = { ...makeCut('b', '00:00:00.000', '00:00:10.000'), transition_in: { type: 'fade', duration: 1 } };
    edl = appendCut(edl, cutB);
    // 10 + 10 - 1 = 19
    assert.equal(computeTotalDuration(edl), 19);
  });
});

describe('Catalog Query Helpers', () => {
  let db: Database.Database;

  before(() => {
    db = openCatalogInMemory();
    seedDB(db);
  });

  after(() => {
    closeCatalog(db);
  });

  it('findScenesByTags filters by tag field/value', () => {
    const results = findScenesByTags(db, { mood: 'happy' });
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => r.tags['mood'] === 'happy'));
  });

  it('findScenesByTags with multiple filters narrows results', () => {
    const results = findScenesByTags(db, { mood: 'happy', setting: 'indoor' });
    assert.equal(results.length, 1);
    assert.equal(results[0].scene_id, 'src1_scene_02');
  });

  it('findScenesByTags returns empty for no match', () => {
    const results = findScenesByTags(db, { mood: 'angry' });
    assert.equal(results.length, 0);
  });

  it('findScenesByTranscript finds by keyword', () => {
    const results = findScenesByTranscript(db, ['important']);
    assert.equal(results.length, 1);
    assert.equal(results[0].scene_id, 'src1_scene_01');
  });

  it('findScenesByDuration filters by range', () => {
    const results = findScenesByDuration(db, 12, 20);
    assert.equal(results.length, 2); // scenes 1 and 2 are 15s each
  });

  it('buildCutFromScene constructs EDLCut', () => {
    const cut = buildCutFromScene(db, 'src1_scene_00', 'My Cut');
    assert.equal(cut.source_id, 'src1');
    assert.equal(cut.scene_id, 'src1_scene_00');
    assert.equal(cut.start, '00:00:00.000');
    assert.equal(cut.end, '00:00:10.000');
    assert.equal(cut.label, 'My Cut');
    assert.equal(cut.taxonomy_snapshot['mood'], 'happy');
    assert.equal(cut.transcript_excerpt, 'Hello world');
    assert.ok(cut.id.length > 0);
  });

  it('buildCutFromScene throws for missing scene', () => {
    assert.throws(() => buildCutFromScene(db, 'nonexistent'), /Scene not found/);
  });
});

describe('Work Order Generation', () => {
  let db: Database.Database;

  before(() => {
    db = openCatalogInMemory();
    seedDB(db);
  });

  after(() => {
    closeCatalog(db);
  });

  it('generateWorkOrders creates one per cut', () => {
    let edl = createEmptyEDL(makeBrief());
    const cutA = makeCut('a', '00:00:00.000', '00:00:05.000');
    cutA.source_id = 'src1';
    edl = appendCut(edl, cutA);
    const cutB = makeCut('b', '00:00:05.000', '00:00:10.000');
    cutB.source_id = 'src1';
    edl = appendCut(edl, cutB);

    const orders = generateWorkOrders(edl, '/tmp/project', db);
    assert.equal(orders.length, 2);
    assert.equal(orders[0].cut_id, 'a');
    assert.equal(orders[0].task, 'render_cut');
    assert.equal(orders[0].start, '00:00:00.000');
    assert.equal(orders[1].cut_id, 'b');
    assert.ok(orders[0].output_path.includes('cut_a'));
  });

  it('selectRenderingStrategy returns per_cut for geometric intents', () => {
    let edl = createEmptyEDL(makeBrief());
    const cut = makeCut('a', '00:00:00.000', '00:00:05.000');
    cut.intent = { intent_class: 'INTENT_CENTER' };
    edl = appendCut(edl, cut);
    assert.equal(selectRenderingStrategy(edl), 'per_cut');
  });

  it('selectRenderingStrategy returns full_sequence for stylistic only', () => {
    let edl = createEmptyEDL(makeBrief());
    edl = appendCut(edl, makeCut('a', '00:00:00.000', '00:00:05.000'));
    edl = appendCut(edl, makeCut('b', '00:00:05.000', '00:00:10.000'));
    assert.equal(selectRenderingStrategy(edl), 'full_sequence');
  });
});

describe('SRT Generation', () => {
  let db: Database.Database;

  before(() => {
    db = openCatalogInMemory();
    seedDB(db);
  });

  after(() => {
    closeCatalog(db);
  });

  it('generateSRT produces correct timestamps', () => {
    let edl = createEmptyEDL(makeBrief());
    // Cut from scene 0 (0-10s), then scene 1 (10-25s)
    const cutA = makeCut('a', '00:00:00.000', '00:00:10.000');
    cutA.scene_id = 'src1_scene_00';
    const cutB = makeCut('b', '00:00:10.000', '00:00:25.000');
    cutB.scene_id = 'src1_scene_01';
    edl = appendCut(edl, cutA);
    edl = appendCut(edl, cutB);

    const srt = generateSRT(edl, db);

    // Scene 0 transcript: 1s-4s relative to cut start (0s), so 1s-4s in sequence
    assert.ok(srt.includes('00:00:01,000 --> 00:00:04,000'));
    assert.ok(srt.includes('Hello world'));

    // Scene 1 transcript: 12s-15s in source, cut starts at 10s, offset = 10s in sequence
    // so (12-10)+10 = 12s, (15-10)+10 = 15s
    assert.ok(srt.includes('00:00:12,000 --> 00:00:15,000'));
    assert.ok(srt.includes('Something important'));
  });
});
