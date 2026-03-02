/** Convert seconds to HH:MM:SS.mmm format */
export function secondsToTimestamp(seconds: number): string {
  // Round to nearest millisecond first, then decompose to avoid carry bugs
  const totalMs = Math.round(seconds * 1000);
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const whole = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return (
    String(h).padStart(2, '0') +
    ':' +
    String(m).padStart(2, '0') +
    ':' +
    String(whole).padStart(2, '0') +
    '.' +
    String(ms).padStart(3, '0')
  );
}

/** Convert HH:MM:SS, MM:SS, or SSH.mmm to seconds */
export function timestampToSeconds(ts: string): number {
  if (typeof ts === 'number') return ts;
  const parts = ts.split(':');
  let result: number;

  if (parts.length === 3) {
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const s = parseFloat(parts[2]);
    result = h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const m = parseInt(parts[0], 10);
    const s = parseFloat(parts[1]);
    result = m * 60 + s;
  } else if (parts.length === 1) {
    result = parseFloat(parts[0]);
  } else {
    throw new Error(`Invalid timestamp: ${ts}`);
  }

  if (isNaN(result)) {
    throw new Error(`Invalid timestamp: ${ts}`);
  }
  return result;
}

/** Calculate midpoint between two timestamps */
export function midpointTimestamp(start: string, end: string): string {
  const startSec = timestampToSeconds(start);
  const endSec = timestampToSeconds(end);
  return secondsToTimestamp((startSec + endSec) / 2);
}
