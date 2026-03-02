import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { verifyGeometry, detectFaceCentroid } from './index.js';
import { detectFaces } from './face-detect.js';
import { GEOMETRIC_CONSTRAINTS } from '../../common/types.js';

describe('detectFaces (BlazeFace ONNX)', () => {
  it('detects a face in a close-up frame', async () => {
    const wsDir = readdirSync('.pi-workspace')[0];
    if (!wsDir) return; // skip if no workspace from integration test
    const buf = await readFile(join('.pi-workspace', wsDir, 'frames', 'frame_0000.jpg'));
    const faces = await detectFaces(buf);
    assert.ok(faces.length >= 1, 'Expected at least 1 face in close-up frame');
    // Centroid should be in the left half of the frame (face is left-of-center)
    assert.ok(faces[0].centroid.x_pct < 0.5, `Expected face in left half, got x=${faces[0].centroid.x_pct}`);
  });

  it('returns empty array for frames without faces', async () => {
    // Create a solid black image — no face
    const sharp = (await import('sharp')).default;
    const blackImg = await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 0, g: 0, b: 0 } },
    }).jpeg().toBuffer();
    const faces = await detectFaces(blackImg);
    assert.equal(faces.length, 0);
  });
});

describe('detectFaceCentroid', () => {
  it('returns centroid of the largest face', async () => {
    const wsDir = readdirSync('.pi-workspace')[0];
    if (!wsDir) return;
    const buf = await readFile(join('.pi-workspace', wsDir, 'frames', 'frame_0000.jpg'));
    const centroid = await detectFaceCentroid(buf);
    assert.ok(centroid !== null, 'Expected a face centroid');
    assert.ok(centroid!.x_pct > 0 && centroid!.x_pct < 1);
    assert.ok(centroid!.y_pct > 0 && centroid!.y_pct < 1);
  });

  it('returns null for image with no faces', async () => {
    const sharp = (await import('sharp')).default;
    const blackImg = await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 0, g: 0, b: 0 } },
    }).jpeg().toBuffer();
    const centroid = await detectFaceCentroid(blackImg);
    assert.equal(centroid, null);
  });
});

describe('verifyGeometry', () => {
  it('skips verification for INTENT_STYLISTIC', async () => {
    const result = await verifyGeometry('/tmp/nonexistent.mp4', 'INTENT_STYLISTIC');
    assert.equal(result.result, 'pass');
    assert.ok(result.message?.includes('Stylistic'));
  });

  it('runs full verification on the rendered test clip', async () => {
    // The integration test renders to /tmp/agent_renders/test_sample_edit.mp4
    // which is the longest scene — a crowd shot, may or may not have detectable faces
    const result = await verifyGeometry(
      '/tmp/agent_renders/test_sample_edit.mp4',
      'INTENT_CENTER',
    );
    // Either pass (face in center or no face) — just verify it runs without crashing
    assert.ok(['pass', 'fail'].includes(result.result));
    assert.ok(result.message);
  });
});

describe('GEOMETRIC_CONSTRAINTS', () => {
  it('CENTER requires 45-55% on both axes', () => {
    const c = GEOMETRIC_CONSTRAINTS.INTENT_CENTER;
    assert.equal(c.x[0].min, 0.45);
    assert.equal(c.x[0].max, 0.55);
    assert.equal(c.y[0].min, 0.45);
    assert.equal(c.y[0].max, 0.55);
  });

  it('THIRDS has two valid ranges per axis', () => {
    const c = GEOMETRIC_CONSTRAINTS.INTENT_THIRDS;
    assert.equal(c.x.length, 2);
    assert.equal(c.y.length, 2);
  });

  it('HEADROOM is unconstrained on X, <20% on Y', () => {
    const c = GEOMETRIC_CONSTRAINTS.INTENT_HEADROOM;
    assert.equal(c.x.length, 0);
    assert.equal(c.y[0].max, 0.20);
  });
});
