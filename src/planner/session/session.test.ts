import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import type Database from 'better-sqlite3';
import { createProject, closeProject, writeProjectBrief, type ProjectHandle } from '../project.js';
import { insertSource, insertScenes } from '../catalog/queries.js';
import { getProjectStats, getSourceByFilename } from '../catalog/queries.js';
import { getProjectStatus, formatStatusSummary, listProjects, resumeSession } from './recovery.js';
import { buildSessionContext, queryCatalogSlice, summarizeCatalog } from './context.js';
import { detectSourceChanges, formatChangeReport } from './source-changes.js';
import { loadConfig, saveConfig, resolveConfigPath } from '../../common/config.js';
import { writeEDL, createEmptyEDL } from '../edl/edl.js';
import type { ProjectBrief, AgentConfig } from '../../common/types.js';
import { join } from 'node:path';

const testBrief: ProjectBrief = {
  project_type: 'test_video',
  target_duration: '00:02:00.000',
  output_platform: 'youtube',
  creative_brief: 'Test project',
  taxonomy: { fields: [] },
};

function seedSource(db: Database.Database, id: string, filename: string) {
  insertSource(db, {
    source_id: id,
    filename,
    file_hash: `hash_${id}`,
    duration: '00:00:10.000',
    resolution: '1920x1080',
    codec: 'h264',
    fps: 30,
    ingested_at: new Date().toISOString(),
  });
  insertScenes(db, id, [
    { index: 0, start: '00:00:00.000', end: '00:00:05.000', duration_seconds: 5, midframe_timestamp: '00:00:02.500' },
    { index: 1, start: '00:00:05.000', end: '00:00:10.000', duration_seconds: 5, midframe_timestamp: '00:00:07.500' },
  ]);
}

// ─── Recovery Tests ──────────────────────────────────────────────

describe('Session Recovery', () => {
  let handle: ProjectHandle;

  before(async () => {
    handle = await createProject('Recovery Test');
    seedSource(handle.db, 'src_01', '/tmp/clip1.mp4');
    seedSource(handle.db, 'src_02', '/tmp/clip2.mp4');
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should return project status with correct counts', () => {
    const status = getProjectStatus(handle);
    assert.equal(status.source_count, 2);
    assert.equal(status.scene_count, 4);
    assert.equal(status.cataloged_count, 0);
    assert.equal(status.edl_version, null);
    assert.equal(status.project.name, 'Recovery Test');
  });

  it('should include EDL info when EDL exists', async () => {
    const edl = createEmptyEDL(testBrief);
    edl.sequence.push({
      id: 'cut_01', source_id: 'src_01', scene_id: 'src_01_scene_00',
      start: '00:00:00.000', end: '00:00:05.000', label: 'cut1',
      taxonomy_snapshot: {}, transcript_excerpt: null,
      intent: { intent_class: 'INTENT_CENTER' }, effects: [],
      transition_in: null, transition_out: null,
    });
    await writeEDL(handle.path, edl);

    const status = getProjectStatus(handle);
    assert.equal(status.edl_version, 1);
    assert.equal(status.edl_cut_count, 1);
    assert.ok(status.edl_total_duration);
  });

  it('should format a human-readable summary', () => {
    const status = getProjectStatus(handle);
    const summary = formatStatusSummary(status);
    assert.ok(summary.includes('Recovery Test'));
    assert.ok(summary.includes('Sources: 2'));
    assert.ok(summary.includes('Scenes: 4'));
  });

  it('should list projects', async () => {
    const projects = await listProjects();
    assert.ok(projects.length >= 1);
    const found = projects.find((p) => p.id === handle.meta.id);
    assert.ok(found);
  });

  it('should resume a session by project ID', async () => {
    const { handle: resumed, status } = await resumeSession(handle.meta.id);
    assert.equal(status.project.id, handle.meta.id);
    closeProject(resumed);
  });
});

// ─── Queries Tests ───────────────────────────────────────────────

describe('New Catalog Queries', () => {
  let handle: ProjectHandle;

  before(async () => {
    handle = await createProject('Query Test');
    seedSource(handle.db, 'src_01', '/tmp/q1.mp4');
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('getProjectStats returns correct counts', () => {
    const stats = getProjectStats(handle.db);
    assert.equal(stats.source_count, 1);
    assert.equal(stats.scene_count, 2);
    assert.equal(stats.cataloged_count, 0);
  });

  it('getSourceByFilename finds a source', () => {
    const src = getSourceByFilename(handle.db, '/tmp/q1.mp4');
    assert.ok(src);
    assert.equal(src.source_id, 'src_01');
  });

  it('getSourceByFilename returns undefined for missing', () => {
    const src = getSourceByFilename(handle.db, '/tmp/nope.mp4');
    assert.equal(src, undefined);
  });
});

// ─── Context Tests ───────────────────────────────────────────────

describe('Context Window Management', () => {
  let handle: ProjectHandle;

  before(async () => {
    handle = await createProject('Context Test');
    seedSource(handle.db, 'src_01', '/tmp/ctx1.mp4');
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('buildSessionContext returns valid shape', async () => {
    const ctx = await buildSessionContext(handle);
    assert.equal(ctx.brief, null); // no brief written
    assert.equal(ctx.edl, null);   // no EDL written
    assert.equal(ctx.stats.source_count, 1);
  });

  it('queryCatalogSlice returns scenes with limit', () => {
    const slice = queryCatalogSlice(handle.db, { limit: 1 });
    assert.equal(slice.scenes.length, 1);
    assert.equal(slice.total_matching, 2);
  });

  it('summarizeCatalog returns compact stats', () => {
    const summary = summarizeCatalog(handle.db);
    assert.equal(summary.source_count, 1);
    assert.equal(summary.scene_count, 2);
    assert.equal(summary.cataloged_pct, 0);
  });
});

// ─── Source Changes Tests ────────────────────────────────────────

describe('Source Change Detection', () => {
  let handle: ProjectHandle;

  before(async () => {
    handle = await createProject('Changes Test');
    seedSource(handle.db, 'src_01', '/tmp/test_sample_sc.mp4');
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('detects missing files', async () => {
    // Pass empty filePaths — the DB source should be "missing"
    const report = await detectSourceChanges(handle, []);
    assert.equal(report.changes.length, 1);
    assert.equal(report.changes[0].status, 'missing');
    assert.equal(report.changes[0].filename, '/tmp/test_sample_sc.mp4');
  });

  it('detects added files', async () => {
    // Pass a file not in DB (use the actual test_sample.mp4 to hash)
    const report = await detectSourceChanges(handle, ['/home/jon/Documents/aiimovie/test_sample.mp4']);
    const added = report.changes.find((c) => c.status === 'added');
    assert.ok(added);
  });

  it('formatChangeReport handles empty changes', () => {
    const text = formatChangeReport({ changes: [], has_breaking_changes: false });
    assert.equal(text, 'No source changes detected.');
  });
});

// ─── Config Tests ────────────────────────────────────────────────

describe('Configuration', () => {
  const testConfigPath = '/tmp/agent_test_config.json';

  after(async () => {
    await rm(testConfigPath, { force: true });
  });

  it('returns defaults when config file is missing', async () => {
    const config = await loadConfig('/tmp/nonexistent_config_12345.json');
    assert.equal(config.max_frames, 60);
    assert.equal(config.output_dir, '/tmp/agent_renders');
  });

  it('deep-merges partial config over defaults', async () => {
    await writeFile(testConfigPath, JSON.stringify({ max_frames: 120, scene_detection: { sensitivity: 0.8 } }));
    const config = await loadConfig(testConfigPath);
    assert.equal(config.max_frames, 120);
    assert.equal(config.scene_detection.sensitivity, 0.8);
    assert.equal(config.scene_detection.min_scene_duration, 2.0); // default preserved
    assert.equal(config.output_dir, '/tmp/agent_renders'); // default preserved
  });

  it('round-trips save and load', async () => {
    const config = await loadConfig(); // defaults
    config.max_frames = 99;
    await saveConfig(config, testConfigPath);
    const loaded = await loadConfig(testConfigPath);
    assert.equal(loaded.max_frames, 99);
  });

  it('resolveConfigPath returns expected path', () => {
    const path = resolveConfigPath();
    assert.ok(path.includes('config.json'));
  });
});
