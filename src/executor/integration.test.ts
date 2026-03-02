import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fastHash } from '../common/hash.js';
import { createWorkspace, workspacePath, workspaceExists, readMeta, isStale } from '../common/workspace.js';
import { detectScenes } from './heuristics/scene-detect.js';
import { detectAudioPeaks } from './heuristics/audio-peaks.js';
import { extractFrames } from './context/frame-extract.js';
import { stitchGrid } from './context/grid-stitch.js';
import { buildManifest, probeMedia } from './context/manifest.js';
import { renderStructured } from './execution/structured.js';
import { executeRawCLI } from './execution/raw-cli.js';
import { runSanityChecks } from './execution/sanity.js';
import { executeWithRetry } from './execution/retry.js';
import type { RetryTier } from './execution/retry.js';
import { verifyGeometry } from './verification/index.js';
import { DEFAULT_CONFIG } from '../common/types.js';
import type { SceneBoundary, AudioPeak, FrameInfo } from '../common/types.js';

const TEST_VIDEO = join(process.cwd(), 'test_sample.mp4');
let wsPath: string;
let hash: string;
let scenes: SceneBoundary[];
let peaks: AudioPeak[];
let frames: FrameInfo[];

describe('Integration: Executor Pipeline', () => {
  before(async () => {
    // Verify test video exists
    await access(TEST_VIDEO);
  });

  // No cleanup — leave workspace and rendered output for inspection.
  // Workspace: .pi-workspace/media_<hash>/
  // Rendered:  /tmp/agent_renders/test_sample_edit.mp4

  // ── 1a: Workspace & Hashing ──

  it('computes a stable hash for the test video', async () => {
    hash = await fastHash(TEST_VIDEO);
    assert.ok(hash.length > 0);
    // Should be consistent
    const hash2 = await fastHash(TEST_VIDEO);
    assert.equal(hash, hash2);
  });

  it('creates a workspace from the hash', async () => {
    wsPath = await createWorkspace(hash, 'test_sample.mp4');
    assert.ok(wsPath.includes(hash));
    const meta = await readMeta(hash);
    assert.equal(meta.source_filename, 'test_sample.mp4');
    assert.equal(isStale(meta, 7), false);
  });

  // ── 1b: Heuristic Pass ──

  it('detects scenes in the test video', async () => {
    const result = await detectScenes(
      TEST_VIDEO,
      wsPath,
      DEFAULT_CONFIG.scene_detection,
    );
    scenes = result.scenes;

    assert.ok(scenes.length >= 1, `Expected at least 1 scene, got ${scenes.length}`);
    assert.equal(scenes[0].index, 0);
    assert.ok(scenes[0].start);
    assert.ok(scenes[0].end);
    assert.ok(scenes[0].duration_seconds > 0);

    // Verify scenes.json was written
    const raw = await readFile(join(wsPath, 'scenes.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    assert.ok(Array.isArray(parsed));
    assert.equal(parsed.length, scenes.length);
  });

  it('detects audio peaks in the test video', async () => {
    peaks = await detectAudioPeaks(
      TEST_VIDEO,
      wsPath,
      DEFAULT_CONFIG.audio_peaks,
    );

    assert.ok(Array.isArray(peaks));
    // Peaks may be 0 if the audio is quiet — that's valid
    for (const p of peaks) {
      assert.ok(p.timestamp);
      assert.ok(['transient', 'sustained'].includes(p.type));
      assert.ok(p.amplitude > 0);
    }

    // Verify audio_peaks.json was written
    const raw = await readFile(join(wsPath, 'audio_peaks.json'), 'utf-8');
    JSON.parse(raw); // Should not throw
  });

  // ── 1c: Context Assembly ──

  it('extracts frames at scene midpoints', async () => {
    frames = await extractFrames(
      TEST_VIDEO,
      wsPath,
      scenes,
      DEFAULT_CONFIG.max_frames,
    );

    assert.ok(frames.length >= 1);
    assert.ok(frames.length <= DEFAULT_CONFIG.max_frames);

    // Verify frame files exist
    for (const f of frames) {
      await access(join(wsPath, 'frames', `frame_${String(f.grid_position).padStart(4, '0')}.jpg`));
    }
  });

  it('stitches frames into a grid', async () => {
    const gridPath = await stitchGrid(wsPath, frames);
    assert.ok(gridPath.endsWith('grid.jpg'));
    await access(gridPath);
  });

  it('probes media metadata', async () => {
    const probe = await probeMedia(TEST_VIDEO);
    assert.equal(probe.resolution, '1920x1080');
    assert.ok(probe.fps > 0);
    assert.ok(probe.codec);
    assert.ok(probe.duration);
  });

  it('builds a timeline manifest', async () => {
    const manifest = await buildManifest(TEST_VIDEO, wsPath, scenes, peaks, frames);
    assert.equal(manifest.media, 'test_sample.mp4');
    assert.equal(manifest.resolution, '1920x1080');
    assert.ok(manifest.scenes.length >= 1);
    assert.ok(manifest.frames_provided.length >= 1);

    // Verify manifest.json was written
    const raw = await readFile(join(wsPath, 'manifest.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.media, 'test_sample.mp4');
  });

  // ── 1d: Execution & Sanity Checks ──

  it('renders a scene-aligned trim via Tier A structured path', async () => {
    await mkdir('/tmp/agent_renders', { recursive: true });

    // Use the longest detected scene for a meaningful clip
    const longest = [...scenes].sort((a, b) => b.duration_seconds - a.duration_seconds)[0];

    const { outputPath } = await renderStructured(
      {
        execution_tier: 'structured',
        timeline: [
          { file: TEST_VIDEO, start: longest.start, end: longest.end },
        ],
        output_preset: 'h264_fast',
      },
      'test_sample_edit.mp4',
    );

    assert.ok(outputPath.includes('test_sample_edit.mp4'));

    // Run sanity checks — expected duration is the scene duration
    const checks = await runSanityChecks(outputPath, longest.duration_seconds);
    const failures = checks.filter((c) => !c.passed);
    assert.equal(
      failures.length,
      0,
      `Sanity check failures: ${failures.map((f) => f.message).join(', ')}`,
    );
  });

  it('renders a multi-segment concat via Tier A', async () => {
    // Concat first two scenes
    const s0 = scenes[0];
    const s1 = scenes[1];

    const { outputPath } = await renderStructured(
      {
        execution_tier: 'structured',
        timeline: [
          { file: TEST_VIDEO, start: s0.start, end: s0.end },
          { file: TEST_VIDEO, start: s1.start, end: s1.end },
        ],
        output_preset: 'h264_fast',
      },
      'test_concat.mp4',
    );

    const expectedDur = s0.duration_seconds + s1.duration_seconds;
    const checks = await runSanityChecks(outputPath, expectedDur);
    const failures = checks.filter((c) => !c.passed);
    assert.equal(
      failures.length,
      0,
      `Concat sanity failures: ${failures.map((f) => f.message).join(', ')}`,
    );
  });

  // ── 1d: Raw CLI (Tier B) ──

  it('executes a raw CLI command via Tier B', async () => {
    const result = await executeRawCLI(
      `ffmpeg -i "${TEST_VIDEO}" -ss 00:00:00 -t 2 -c:v libx264 -preset ultrafast -c:a aac -y /tmp/agent_renders/test_raw.mp4`,
    );
    assert.equal(result.exitCode, 0, `ffmpeg failed: ${result.stderr.slice(-200)}`);

    const checks = await runSanityChecks('/tmp/agent_renders/test_raw.mp4', 2.0);
    const failures = checks.filter((c) => !c.passed);
    assert.equal(failures.length, 0, `Raw CLI sanity failures: ${failures.map((f) => f.message).join(', ')}`);
  });

  // ── Sanity check failure cases ──

  it('sanity checks catch missing file', async () => {
    const checks = await runSanityChecks('/tmp/agent_renders/nonexistent_file.mp4');
    assert.ok(checks.some((c) => !c.passed && c.check === 'file_size'));
  });

  it('sanity checks catch duration deviation', async () => {
    // The single-scene edit is ~22s, so expecting 1s should fail
    const checks = await runSanityChecks('/tmp/agent_renders/test_sample_edit.mp4', 1.0);
    const durCheck = checks.find((c) => c.check === 'duration');
    assert.ok(durCheck && !durCheck.passed, 'Expected duration deviation failure');
  });

  // ── 1e: Retry Matrix ──

  it('retry matrix escalates through tiers on failure', async () => {
    // Mock VLM callback that always returns a bad command (to test escalation)
    const corrections: RetryTier[] = [];
    const mockVLM = async (tier: RetryTier, _error: string) => {
      corrections.push(tier);
      return ['echo "still broken" && exit 1'];
    };

    const result = await executeWithRetry(
      { execution_tier: 'raw_cli', commands: ['exit 1'] },
      '/tmp/agent_renders/retry_test.mp4',
      mockVLM,
    );

    assert.equal(result.success, false);
    assert.deepEqual(corrections, [1, 2, 3], 'Should escalate through all 3 tiers');
  });

  // ── 1a: Workspace cache re-use ──

  it('detects existing workspace on re-hash', async () => {
    assert.equal(await workspaceExists(hash), true);
    const meta = await readMeta(hash);
    assert.equal(meta.source_filename, 'test_sample.mp4');
    assert.equal(isStale(meta, 7), false);
  });

  // ── 1f: Verification ──

  it('runs geometric verification on rendered output', async () => {
    const result = await verifyGeometry(
      '/tmp/agent_renders/test_sample_edit.mp4',
      'INTENT_CENTER',
      { width: 1920, height: 1080 },
    );
    // The crowd shot may or may not have a detectable face
    assert.ok(['pass', 'fail'].includes(result.result));
    assert.ok(result.message);
  });
});
