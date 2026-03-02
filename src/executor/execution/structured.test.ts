import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs } from './structured.js';
import type { StructuredTimeline } from '../../common/types.js';

describe('buildFfmpegArgs', () => {
  it('builds args for single-segment trim', () => {
    const timeline: StructuredTimeline = {
      execution_tier: 'structured',
      timeline: [
        { file: '/tmp/test.mp4', start: '00:00:05', end: '00:00:10' },
      ],
      output_preset: 'h264_fast',
    };
    const args = buildFfmpegArgs(timeline, '/tmp/agent_renders/out.mp4');
    assert.ok(args.includes('-i'));
    assert.ok(args.includes('/tmp/test.mp4'));
    assert.ok(args.includes('-ss'));
    assert.ok(args.includes('00:00:05'));
    assert.ok(args.includes('-to'));
    assert.ok(args.includes('00:00:10'));
    assert.ok(args.includes('-y'));
    assert.ok(args.includes('/tmp/agent_renders/out.mp4'));
  });

  it('applies video filters for single segment', () => {
    const timeline: StructuredTimeline = {
      execution_tier: 'structured',
      timeline: [
        { file: '/tmp/test.mp4', start: '00:00:00', end: '00:00:05' },
      ],
      filters: { vignette: true, eq: 'brightness=0.1' },
    };
    const args = buildFfmpegArgs(timeline, '/tmp/out.mp4');
    const vfIdx = args.indexOf('-vf');
    assert.ok(vfIdx >= 0);
    const vfValue = args[vfIdx + 1];
    assert.ok(vfValue.includes('vignette'));
    assert.ok(vfValue.includes('eq=brightness=0.1'));
  });

  it('builds filter_complex for multi-segment concat', () => {
    const timeline: StructuredTimeline = {
      execution_tier: 'structured',
      timeline: [
        { file: '/tmp/a.mp4', start: '00:00:00', end: '00:00:05' },
        { file: '/tmp/b.mp4', start: '00:00:00', end: '00:00:05' },
      ],
    };
    const args = buildFfmpegArgs(timeline, '/tmp/out.mp4');
    assert.ok(args.includes('-filter_complex'));
    // Should have two -i flags
    const iCount = args.filter((a) => a === '-i').length;
    assert.equal(iCount, 2);
    // -map should be separate args, not embedded in filter_complex
    assert.ok(args.includes('-map'), 'Expected -map as separate arg');
    const fcValue = args[args.indexOf('-filter_complex') + 1];
    assert.ok(!fcValue.includes('-map'), 'filter_complex should not contain -map');
  });

  it('builds xfade filter for transitions', () => {
    const timeline: StructuredTimeline = {
      execution_tier: 'structured',
      timeline: [
        { file: '/tmp/a.mp4', start: '00:00:00', end: '00:00:05', transition: { type: 'fade', duration: 0.5 } },
        { file: '/tmp/b.mp4', start: '00:00:00', end: '00:00:05' },
      ],
    };
    const args = buildFfmpegArgs(timeline, '/tmp/out.mp4');
    const fcIdx = args.indexOf('-filter_complex');
    assert.ok(fcIdx >= 0);
    const fc = args[fcIdx + 1];
    assert.ok(fc.includes('xfade'));
    assert.ok(fc.includes('acrossfade'));
  });

  it('defaults to h264_high preset', () => {
    const timeline: StructuredTimeline = {
      execution_tier: 'structured',
      timeline: [
        { file: '/tmp/test.mp4', start: '00:00:00', end: '00:00:05' },
      ],
    };
    const args = buildFfmpegArgs(timeline, '/tmp/out.mp4');
    assert.ok(args.includes('libx264'));
    assert.ok(args.includes('-crf'));
    assert.ok(args.includes('18'));
  });
});
