import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StubAdapter, PiAIAdapter } from './adapter.js';
import type { VLMMessage } from './adapter.js';

describe('StubAdapter', () => {
  it('returns canned response', async () => {
    const stub = new StubAdapter(() => ({
      content: 'hello',
      finish_reason: 'stop',
    }));

    const result = await stub.chat([{ role: 'user', content: 'hi' }]);
    assert.equal(result.content, 'hello');
    assert.equal(result.finish_reason, 'stop');
  });

  it('records calls', async () => {
    const stub = new StubAdapter(() => ({
      content: 'ok',
      finish_reason: 'stop',
    }));

    const msgs: VLMMessage[] = [{ role: 'user', content: 'test' }];
    await stub.chat(msgs);
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(stub.calls[0], msgs);
  });

  it('cycles through handlers', async () => {
    const stub = new StubAdapter([
      () => ({ content: 'first', finish_reason: 'stop' }),
      () => ({ content: 'second', finish_reason: 'stop' }),
    ]);

    const r1 = await stub.chat([{ role: 'user', content: '1' }]);
    const r2 = await stub.chat([{ role: 'user', content: '2' }]);
    const r3 = await stub.chat([{ role: 'user', content: '3' }]);
    assert.equal(r1.content, 'first');
    assert.equal(r2.content, 'second');
    assert.equal(r3.content, 'second'); // stays on last handler
  });
});

describe('PiAIAdapter', () => {
  it('throws without vlm_endpoint', () => {
    assert.throws(
      () => PiAIAdapter.fromConfig({
        vlm_model: 'test',
        scene_detection: { sensitivity: 0.4, min_scene_duration: 2 },
        audio_peaks: { sustained_window: 4000, sustained_threshold: 0.15, transient_window: 400, transient_threshold: 0.4, dedup_interval: 1 },
        max_frames: 60,
        max_parallel_ingest: 4,
        workspace_staleness_days: 7,
        output_dir: '/tmp/agent_renders',
      }),
      /vlm_endpoint is required/,
    );
  });

  it('throws without vlm_model', () => {
    assert.throws(
      () => PiAIAdapter.fromConfig({
        vlm_endpoint: 'http://localhost:8000/v1',
        scene_detection: { sensitivity: 0.4, min_scene_duration: 2 },
        audio_peaks: { sustained_window: 4000, sustained_threshold: 0.15, transient_window: 400, transient_threshold: 0.4, dedup_interval: 1 },
        max_frames: 60,
        max_parallel_ingest: 4,
        workspace_staleness_days: 7,
        output_dir: '/tmp/agent_renders',
      }),
      /vlm_model is required/,
    );
  });
});
