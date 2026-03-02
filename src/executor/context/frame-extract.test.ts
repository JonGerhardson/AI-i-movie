import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { planFrameTimestamps } from './frame-extract.js';
import type { SceneBoundary } from '../../common/types.js';

function makeScene(index: number, startSec: number, endSec: number): SceneBoundary {
  const fmt = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(Math.floor(sec)).padStart(2, '0')}.${String(Math.round((sec - Math.floor(sec)) * 1000)).padStart(3, '0')}`;
  };
  return {
    index,
    start: fmt(startSec),
    end: fmt(endSec),
    duration_seconds: endSec - startSec,
    midframe_timestamp: fmt((startSec + endSec) / 2),
  };
}

describe('planFrameTimestamps', () => {
  it('extracts midpoint for short scenes', () => {
    const scenes = [makeScene(0, 0, 5), makeScene(1, 5, 10)];
    const frames = planFrameTimestamps(scenes, 60);
    assert.equal(frames.length, 2);
    assert.equal(frames[0].timestamp, '00:00:02.500');
    assert.equal(frames[1].timestamp, '00:00:07.500');
  });

  it('extracts multiple frames for scenes >10s', () => {
    const scenes = [makeScene(0, 0, 20)];
    const frames = planFrameTimestamps(scenes, 60);
    // 20s scene → frames at 2.5, 7.5, 12.5, 17.5
    assert.ok(frames.length > 1);
    assert.equal(frames[0].sceneIndex, 0);
  });

  it('enforces hard cap', () => {
    // 100 short scenes → should cap at maxFrames
    const scenes = Array.from({ length: 100 }, (_, i) => makeScene(i, i * 3, (i + 1) * 3));
    const frames = planFrameTimestamps(scenes, 10);
    assert.equal(frames.length, 10);
  });

  it('returns empty for empty scenes', () => {
    const frames = planFrameTimestamps([], 60);
    assert.equal(frames.length, 0);
  });
});
