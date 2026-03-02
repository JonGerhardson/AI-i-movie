import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StubAdapter } from '../common/vlm/adapter.js';
import { buildSystemPrompt } from '../common/vlm/system-prompt.js';
import type { TimelineManifest } from '../common/types.js';

const TEST_MANIFEST: TimelineManifest = {
  media: 'test.mp4',
  resolution: '1920x1080',
  duration: '00:00:10',
  codec: 'h264',
  fps: 30,
  scenes: [
    { index: 0, start: '00:00:00', end: '00:00:05', midframe_grid_pos: 0 },
    { index: 1, start: '00:00:05', end: '00:00:10', midframe_grid_pos: 1 },
  ],
  audio_peaks: [],
  frames_provided: [
    { grid_position: 0, timestamp: '00:00:02.5', scene_index: 0 },
    { grid_position: 1, timestamp: '00:00:07.5', scene_index: 1 },
  ],
};

describe('buildSystemPrompt', () => {
  it('includes manifest JSON', () => {
    const prompt = buildSystemPrompt(TEST_MANIFEST);
    assert.ok(prompt.includes('"media": "test.mp4"'));
    assert.ok(prompt.includes('"resolution": "1920x1080"'));
  });

  it('includes editing persona', () => {
    const prompt = buildSystemPrompt(TEST_MANIFEST);
    assert.ok(prompt.includes('expert video editor'));
  });

  it('includes grid reference when path provided', () => {
    const prompt = buildSystemPrompt(TEST_MANIFEST, '/tmp/grid.jpg');
    assert.ok(prompt.includes('Visual Reference'));
    assert.ok(prompt.includes('grid image'));
  });

  it('omits grid reference when no path', () => {
    const prompt = buildSystemPrompt(TEST_MANIFEST);
    assert.ok(!prompt.includes('Visual Reference'));
  });
});

describe('StubAdapter in loop context', () => {
  it('can produce structured VLM output', async () => {
    const vlmOutput = `\`\`\`json
{"intent_class": "INTENT_STYLISTIC", "rationale": "Add vignette effect"}
\`\`\`
\`\`\`json
{"execution_tier": "structured", "timeline": [{"file": "/tmp/test.mp4", "start": "00:00:00", "end": "00:00:05"}], "filters": {"vignette": true}, "output_preset": "h264_high"}
\`\`\``;

    const stub = new StubAdapter(() => ({
      content: vlmOutput,
      finish_reason: 'stop',
    }));

    const result = await stub.chat([
      { role: 'system', content: 'test' },
      { role: 'user', content: 'add a vignette' },
    ]);

    assert.ok(result.content.includes('INTENT_STYLISTIC'));
    assert.ok(result.content.includes('vignette'));
  });
});
