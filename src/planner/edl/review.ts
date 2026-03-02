import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EDL, FrameInfo } from '../../common/types.js';
import { stitchGrid } from '../../executor/context/grid-stitch.js';

const OUTPUT_DIR = '/tmp/agent_renders';

export async function extractReviewFrames(
  outputPath: string,
  edl: EDL,
): Promise<string[]> {
  const framesDir = join(OUTPUT_DIR, 'review_frames');
  await mkdir(framesDir, { recursive: true });

  const framePaths: string[] = [];
  let positionOffset = 0;

  for (let i = 0; i < edl.sequence.length; i++) {
    const cut = edl.sequence[i];
    const cutDuration = parseTimeDiff(cut.end, cut.start);
    const midpoint = positionOffset + cutDuration / 2;

    const framePath = join(framesDir, `frame_${String(i).padStart(3, '0')}.jpg`);
    await extractFrame(outputPath, midpoint, framePath);
    framePaths.push(framePath);

    positionOffset += cutDuration;
    if (cut.transition_in) {
      positionOffset -= cut.transition_in.duration;
    }
  }

  return framePaths;
}

export async function buildReviewGrid(
  frames: string[],
  edl: EDL,
): Promise<string> {
  const workDir = join(OUTPUT_DIR, 'review_grid');
  const framesDir = join(workDir, 'frames');
  await mkdir(framesDir, { recursive: true });

  // Copy/link frames to expected structure
  const { copyFile } = await import('node:fs/promises');
  for (let i = 0; i < frames.length; i++) {
    await copyFile(frames[i], join(framesDir, `frame_${String(i).padStart(3, '0')}.jpg`));
  }

  const frameInfos: FrameInfo[] = edl.sequence.map((cut, i) => ({
    grid_position: i,
    timestamp: cut.label || `Cut ${i + 1}`,
    scene_index: i,
  }));

  return stitchGrid(workDir, frameInfos);
}

export function presentReview(gridPath: string, edl: EDL): string {
  const lines: string[] = [
    `Review Grid: ${gridPath}`,
    `Cuts: ${edl.sequence.length}`,
    '',
  ];

  for (let i = 0; i < edl.sequence.length; i++) {
    const cut = edl.sequence[i];
    const dur = parseTimeDiff(cut.end, cut.start);
    lines.push(`  ${i + 1}. [${cut.label}] ${dur.toFixed(1)}s — ${cut.intent.intent_class}`);
  }

  lines.push('', 'Approve or revise?');
  return lines.join('\n');
}

function parseTimeDiff(end: string, start: string): number {
  return parseTimeToSeconds(end) - parseTimeToSeconds(start);
}

function parseTimeToSeconds(ts: string): number {
  const parts = ts.split(':');
  if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  }
  return parseFloat(ts);
}

function extractFrame(inputPath: string, timeSec: number, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-ss', String(timeSec),
      '-i', inputPath,
      '-frames:v', '1',
      '-y', outputPath,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg frame extract failed: ${stderr.slice(-300)}`));
      else resolve();
    });
  });
}
