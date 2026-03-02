import { spawn } from 'node:child_process';
import type {
  IntentClass,
  VerificationResult,
  AxisRange,
} from '../../common/types.js';
import { GEOMETRIC_CONSTRAINTS } from '../../common/types.js';
import { detectFaces } from './face-detect.js';

/**
 * Extract a single frame from a video at the midpoint for verification.
 */
function extractVerificationFrame(videoPath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Get duration first, then extract mid frame
    const probe = spawn('ffprobe', [
      '-v', 'quiet',
      '-show_entries', 'format=duration',
      '-of', 'csv=p=0',
      videoPath,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let durStr = '';
    probe.stdout.on('data', (chunk: Buffer) => { durStr += chunk.toString(); });

    probe.on('close', () => {
      const duration = parseFloat(durStr.trim()) || 1;
      const midpoint = duration / 2;

      const chunks: Buffer[] = [];
      const proc = spawn('ffmpeg', [
        '-ss', String(midpoint),
        '-i', videoPath,
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });

      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      proc.stdout.on('end', () => resolve(Buffer.concat(chunks)));
      proc.on('error', reject);
    });
  });
}

/**
 * Detect the primary face centroid in an image buffer using BlazeFace ONNX.
 * Returns the centroid of the largest detected face, or null if no face found.
 */
export async function detectFaceCentroid(
  imageBuffer: Buffer,
): Promise<{ x_pct: number; y_pct: number } | null> {
  const faces = await detectFaces(imageBuffer);
  if (faces.length === 0) return null;

  // Pick the largest face by bounding box area
  let best = faces[0];
  let bestArea = 0;
  for (const f of faces) {
    const area = (f.box.x_max - f.box.x_min) * (f.box.y_max - f.box.y_min);
    if (area > bestArea) {
      bestArea = area;
      best = f;
    }
  }

  return best.centroid;
}

/**
 * Check if a centroid falls within any of the allowed axis ranges.
 */
function inRange(value: number, ranges: AxisRange[]): boolean {
  if (ranges.length === 0) return true; // unconstrained
  return ranges.some((r) => value >= r.min && value <= r.max);
}

/**
 * Run deterministic geometric verification on a rendered output.
 *
 * Only runs for geometric intent classes (CENTER, THIRDS, HEADROOM).
 * Returns a pass/fail with pixel delta feedback for the VLM on failure.
 */
export async function verifyGeometry(
  outputPath: string,
  intentClass: IntentClass,
  outputResolution?: { width: number; height: number },
): Promise<VerificationResult> {
  // Stylistic intents skip geometric verification
  if (intentClass === 'INTENT_STYLISTIC') {
    return {
      intent_class: intentClass,
      result: 'pass',
      message: 'Stylistic intent — geometric verification skipped',
    };
  }

  const frameBuffer = await extractVerificationFrame(outputPath);
  const centroid = await detectFaceCentroid(frameBuffer);

  if (centroid === null) {
    return {
      intent_class: intentClass,
      result: 'pass',
      message: 'No face detected in output — geometric verification skipped',
    };
  }

  const constraints = GEOMETRIC_CONSTRAINTS[intentClass];
  const xOk = inRange(centroid.x_pct, constraints.x);
  const yOk = inRange(centroid.y_pct, constraints.y);

  if (xOk && yOk) {
    return {
      intent_class: intentClass,
      result: 'pass',
      face_centroid: centroid,
      message: `Face centroid at X=${(centroid.x_pct * 100).toFixed(0)}%, Y=${(centroid.y_pct * 100).toFixed(0)}% — within ${intentClass} constraints`,
    };
  }

  // Calculate pixel delta for VLM feedback
  const width = outputResolution?.width ?? 1920;
  const height = outputResolution?.height ?? 1080;

  // Find the nearest valid range center for feedback
  const targetX = findNearestRangeCenter(centroid.x_pct, constraints.x);
  const targetY = findNearestRangeCenter(centroid.y_pct, constraints.y);

  return {
    intent_class: intentClass,
    result: 'fail',
    face_centroid: centroid,
    pixel_delta: {
      x_px: Math.round((targetX - centroid.x_pct) * width),
      y_px: Math.round((targetY - centroid.y_pct) * height),
    },
    message: `Face centroid at X=${(centroid.x_pct * 100).toFixed(0)}%, Y=${(centroid.y_pct * 100).toFixed(0)}%. Target for ${intentClass}: X=${constraints.x.map((r) => `${(r.min * 100).toFixed(0)}–${(r.max * 100).toFixed(0)}%`).join(' or ')}, Y=${constraints.y.map((r) => `${(r.min * 100).toFixed(0)}–${(r.max * 100).toFixed(0)}%`).join(' or ')}`,
  };
}

function findNearestRangeCenter(value: number, ranges: AxisRange[]): number {
  if (ranges.length === 0) return value;
  let best = value;
  let bestDist = Infinity;
  for (const r of ranges) {
    const center = (r.min + r.max) / 2;
    const dist = Math.abs(value - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = center;
    }
  }
  return best;
}
