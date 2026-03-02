import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type Database from 'better-sqlite3';
import { openCatalogInMemory, closeCatalog } from './schema.js';
import { insertSource, insertScenes, insertTranscriptSegments, getScenesForSource } from './queries.js';
import { buildSubagentPrompt, parseClassifications, classifySource } from './subagent.js';
import { StubAdapter } from '../../common/vlm/adapter.js';
import type { ProjectBrief, TaxonomyField, SceneBoundary, TranscriptSegment } from '../../common/types.js';
import type { CorrectionRow } from './queries.js';

const TEST_TAXONOMY: TaxonomyField[] = [
  { name: 'shot_type', type: 'enum', values: ['wide', 'medium', 'close'], extensible: true, required: true },
  { name: 'location', type: 'free_text', required: false },
];

const TEST_BRIEF: ProjectBrief = {
  project_type: 'documentary',
  target_duration: '00:05:00',
  output_platform: 'youtube',
  creative_brief: 'Test project',
  taxonomy: { fields: TEST_TAXONOMY },
};

describe('Catalog Subagent', () => {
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
      { index: 0, start: '00:00:00.000', end: '00:00:10.000', duration_seconds: 10, midframe_timestamp: '00:00:05.000' },
      { index: 1, start: '00:00:10.000', end: '00:00:20.000', duration_seconds: 10, midframe_timestamp: '00:00:15.000' },
    ];
    insertScenes(db, 'src_01', scenes);
    const segs: TranscriptSegment[] = [
      { speaker: 'SP1', start: '00:00:01.000', end: '00:00:03.000', text: 'Hello world', words: [] },
    ];
    insertTranscriptSegments(db, 'src_01_scene_00', segs);
  });

  after(() => closeCatalog(db));

  it('should build system prompt with taxonomy and corrections', () => {
    const corrections: CorrectionRow[] = [
      { correction_id: 1, scene_id: 's1', field_name: 'shot_type', original_value: 'wide', corrected_value: 'medium', corrected_at: '2026-01-01' },
    ];
    const prompt = buildSubagentPrompt(TEST_TAXONOMY, corrections);
    assert.ok(prompt.includes('shot_type'));
    assert.ok(prompt.includes('wide, medium, close'));
    assert.ok(prompt.includes('extensible'));
    assert.ok(prompt.includes('Previous Corrections'));
    assert.ok(prompt.includes('corrected to "medium"'));
  });

  it('should build prompt without corrections section when empty', () => {
    const prompt = buildSubagentPrompt(TEST_TAXONOMY, []);
    assert.ok(!prompt.includes('Previous Corrections'));
  });

  it('should parse VLM JSON response', () => {
    const json = JSON.stringify({
      classifications: [
        {
          scene_index: 0,
          taxonomy_tags: { shot_type: 'wide', location: 'park' },
          auto_tags: ['outdoor'],
          description: 'Wide shot of a park',
          proposed_new_values: [],
        },
      ],
    });
    const result = parseClassifications(json, 'src_01');
    assert.equal(result.source_id, 'src_01');
    assert.equal(result.classifications.length, 1);
    assert.equal(result.classifications[0].taxonomy_tags.shot_type, 'wide');
    assert.deepEqual(result.classifications[0].auto_tags, ['outdoor']);
  });

  it('should parse VLM response wrapped in code fences', () => {
    const json = '```json\n{"classifications":[{"scene_index":0,"taxonomy_tags":{"shot_type":"close"},"auto_tags":[],"description":"Close up","proposed_new_values":[]}]}\n```';
    const result = parseClassifications(json, 'src_01');
    assert.equal(result.classifications[0].taxonomy_tags.shot_type, 'close');
  });

  it('should classify source via StubAdapter and write to DB', async () => {
    const stubResponse = {
      classifications: [
        { scene_index: 0, taxonomy_tags: { shot_type: 'wide' }, auto_tags: ['outdoor'], description: 'Wide park shot', proposed_new_values: [] },
        { scene_index: 1, taxonomy_tags: { shot_type: 'medium' }, auto_tags: ['indoor'], description: 'Medium interior', proposed_new_values: [] },
      ],
    };

    const adapter = new StubAdapter(() => ({
      content: JSON.stringify(stubResponse),
      finish_reason: 'stop',
    }));

    const result = await classifySource(adapter, 'src_01', db, '/tmp/nonexistent', TEST_BRIEF);
    assert.equal(result.classifications.length, 2);

    // Verify DB writes
    const scenes = getScenesForSource(db, 'src_01');
    assert.equal(scenes[0].cataloged, 1);
    assert.equal(scenes[0].vlm_description, 'Wide park shot');
    assert.equal(scenes[1].cataloged, 1);
  });
});
