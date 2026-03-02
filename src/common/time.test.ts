import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secondsToTimestamp, timestampToSeconds, midpointTimestamp } from './time.js';

describe('secondsToTimestamp', () => {
  it('converts 0 seconds', () => {
    assert.equal(secondsToTimestamp(0), '00:00:00.000');
  });

  it('converts whole seconds', () => {
    assert.equal(secondsToTimestamp(65), '00:01:05.000');
  });

  it('converts fractional seconds', () => {
    assert.equal(secondsToTimestamp(3661.5), '01:01:01.500');
  });

  it('handles sub-millisecond precision by rounding', () => {
    const result = secondsToTimestamp(1.9999);
    assert.equal(result, '00:00:02.000');
  });

  it('converts large values', () => {
    assert.equal(secondsToTimestamp(7200), '02:00:00.000');
  });
});

describe('timestampToSeconds', () => {
  it('converts zero timestamp', () => {
    assert.equal(timestampToSeconds('00:00:00.000'), 0);
  });

  it('converts HH:MM:SS.mmm', () => {
    assert.equal(timestampToSeconds('01:01:01.500'), 3661.5);
  });

  it('converts without milliseconds', () => {
    assert.equal(timestampToSeconds('00:01:05'), 65);
  });

  it('throws on invalid format', () => {
    assert.throws(() => timestampToSeconds('invalid'), /Invalid timestamp/);
  });
});

describe('midpointTimestamp', () => {
  it('calculates midpoint of two timestamps', () => {
    const mid = midpointTimestamp('00:00:00.000', '00:00:10.000');
    assert.equal(mid, '00:00:05.000');
  });

  it('handles odd durations', () => {
    const mid = midpointTimestamp('00:00:01.000', '00:00:04.000');
    assert.equal(mid, '00:00:02.500');
  });
});
